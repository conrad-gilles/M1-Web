import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { LibraryItem, LibraryPage } from '../../shared/models/library.model';
import { LocalFilesService } from '../../shared/services/local-files.service';
import { LibraryPageComponent } from './library-page';

const item = (id: string, overrides: Partial<LibraryItem> = {}): LibraryItem => ({
  id,
  source: 'upload',
  kind: 'audio',
  title: `Titre ${id}`,
  originalName: `${id}.mp3`,
  folder: null,
  mimeType: 'audio/mpeg',
  size: 1536,
  duration: null,
  lastModified: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  ...overrides,
});
const page = (items: LibraryItem[], overrides: Partial<LibraryPage> = {}): LibraryPage => ({
  items,
  page: 1,
  limit: 10,
  total: items.length,
  pages: 1,
  usedBytes: 512 * 1024 * 1024,
  quotaBytes: 2 * 1024 * 1024 * 1024,
  ...overrides,
});

describe('LibraryPageComponent', () => {
  let fixture: ComponentFixture<LibraryPageComponent>;
  let http: HttpTestingController;
  let probe: ReturnType<typeof vi.fn>;

  const root = () => fixture.nativeElement as HTMLElement;
  const listRequest = () => http.expectOne((request) => request.method === 'GET' && request.url === '/api/library');
  const answer = (request: TestRequest, body: LibraryPage) => {
    request.flush(body);
    fixture.detectChanges();
  };
  const titles = () => Array.from(root().querySelectorAll('.items li b')).map((b) => b.textContent);
  const fileInput = (index: number) => root().querySelectorAll<HTMLInputElement>('input[type=file]')[index];
  const pick = (input: HTMLInputElement, file: File) => {
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));
  };

  beforeEach(() => {
    localStorage.clear();
    probe = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: LocalFilesService, useValue: { probe } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(LibraryPageComponent);
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
    localStorage.clear();
    vi.useRealTimers();
  });

  it('affiche les éléments, leur source et l’espace utilisé', () => {
    answer(listRequest(), page([item('a'), item('b', { source: 'local', kind: 'video', duration: 5400, size: 2e9 })]));

    expect(root().querySelector('h1')?.textContent).toBe('Ma bibliothèque');
    expect(titles()).toEqual(['Titre a', 'Titre b']);
    const details = Array.from(root().querySelectorAll('.items small')).map((s) => s.textContent?.replace(/\s+/g, ' ').trim());
    expect(details[0]).toContain('Fichier envoyé · Audio · 1.5 Ko');
    expect(details[1]).toContain('Fichier local · Vidéo · 1:30:00');
    expect(root().querySelector('.usage span')?.textContent).toBe('512.0 Mo utilisés sur 2.0 Go');
    const bar = root().querySelector('.usage progress')!;
    expect(bar.getAttribute('aria-label')).toBe('Espace utilisé par vos fichiers envoyés');
  });

  it('bibliothèque vide, puis recherche sans résultat : le message le dit', () => {
    vi.useFakeTimers();
    answer(listRequest(), page([]));
    expect(root().querySelector('.items .empty')?.textContent?.trim()).toBe('Votre bibliothèque est vide.');

    const search = root().querySelector<HTMLInputElement>('input[type=search]')!;
    search.value = 'heat';
    search.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(300); // recherche lancée après la saisie
    const request = listRequest();
    expect(request.request.params.get('q')).toBe('heat');
    answer(request, page([]));

    expect(root().querySelector('.items .empty')?.textContent?.trim()).toBe('Aucun élément ne correspond à « heat ».');
  });

  it('envoi d’un fichier : progression, puis message et liste relue', () => {
    answer(listRequest(), page([]));
    root().querySelector<HTMLInputElement>('label input:not([type])')!.value = '';
    pick(fileInput(0), new File(['ID3'], 'chanson.mp3', { type: 'audio/mpeg' }));
    fixture.detectChanges();

    root().querySelector<HTMLButtonElement>('.card button')!.click();
    fixture.detectChanges();
    const upload = http.expectOne({ method: 'POST', url: '/api/library' });
    expect((upload.request.body as FormData).get('title')).toBe('chanson.mp3');
    expect(root().querySelector('.card button')?.textContent?.trim()).toBe('Envoi en cours…');
    upload.flush(item('n', { title: 'chanson.mp3' }));
    fixture.detectChanges();

    expect(root().textContent).toContain('« chanson.mp3 » est dans votre bibliothèque.');
    answer(listRequest(), page([item('n', { title: 'chanson.mp3' })]));
    expect(titles()).toEqual(['chanson.mp3']);
  });

  it('bibliothèque pleine : le message du serveur, traduit en anglais', () => {
    answer(listRequest(), page([]));
    pick(fileInput(0), new File(['ID3'], 'gros.mp3', { type: 'audio/mpeg' }));
    fixture.detectChanges();
    root().querySelector<HTMLButtonElement>('.card button')!.click();
    http
      .expectOne({ method: 'POST', url: '/api/library' })
      .flush(
        { message: 'Bibliothèque pleine (2 Go par compte) : supprimez des éléments' },
        { status: 413, statusText: 'Payload Too Large' },
      );
    TestBed.inject(I18nService).use('en');
    fixture.detectChanges();

    expect(root().textContent).toContain('Library full (2 GB per account): delete some items');
  });

  it('fichier local : durée lue sur place, seules les métadonnées partent (nom, taille, date)', async () => {
    answer(listRequest(), page([]));
    probe.mockResolvedValue({ duration: 5400, kind: 'video' });
    const film = new File(['x'.repeat(10)], 'heat.mkv', { type: 'video/x-matroska', lastModified: 1_700_000_000_000 });

    pick(fileInput(1), film);
    await Promise.resolve();
    await Promise.resolve();
    const request = http.expectOne({ method: 'POST', url: '/api/library/local' });
    expect(request.request.body).toEqual({
      title: 'heat.mkv',
      duration: 5400,
      kind: 'video',
      originalName: 'heat.mkv',
      mimeType: 'video/x-matroska',
      size: 10,
      lastModified: 1_700_000_000_000,
    });
    request.flush(item('l', { source: 'local', title: 'heat.mkv' }));
    fixture.detectChanges();

    expect(root().textContent).toContain('« heat.mkv » est dans votre bibliothèque (fichier local).');
    answer(listRequest(), page([item('l', { source: 'local', title: 'heat.mkv', duration: 5400 })]));
  });

  it('fichier local illisible : message, rien n’est envoyé', async () => {
    answer(listRequest(), page([]));
    probe.mockRejectedValue(new Error('illisible'));

    pick(fileInput(1), new File(['?'], 'bizarre.xyz'));
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(root().textContent).toContain('Ce fichier ne peut pas être lu par votre navigateur.');
  });

  it('suppression : demande confirmation ; annulée, rien ne part ; confirmée, DELETE et liste relue', () => {
    answer(listRequest(), page([item('a')]));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const button = root().querySelector<HTMLButtonElement>('.items button')!;
    expect(button.getAttribute('aria-label')).toBe('Supprimer « Titre a » de ma bibliothèque');

    button.click();
    expect(confirm).toHaveBeenCalledWith(
      'Supprimer « Titre a » ? Il disparaîtra aussi des salons où vous l’avez ajouté.',
    );

    confirm.mockReturnValue(true);
    button.click();
    http.expectOne({ method: 'DELETE', url: '/api/library/a' }).flush(null, { status: 204, statusText: 'No Content' });
    fixture.detectChanges();
    expect(root().textContent).toContain('« Titre a » a été supprimé.');
    answer(listRequest(), page([]));
  });

  it('pagination : page suivante, puis retour quand la dernière page se vide', () => {
    answer(listRequest(), page([item('a')], { pages: 2, total: 11 }));
    const next = Array.from(root().querySelectorAll<HTMLButtonElement>('.pager button')).at(-1)!;
    next.click();
    const second = listRequest();
    expect(second.request.params.get('page')).toBe('2');
    answer(second, page([], { page: 2, pages: 1, total: 10 }));

    const back = listRequest();
    expect(back.request.params.get('page')).toBe('1');
    answer(back, page([item('a')]));
  });

  it('chargement impossible : message d’erreur', () => {
    listRequest().flush(null, { status: 500, statusText: 'Error' });
    fixture.detectChanges();

    expect(root().querySelector('.message.error')?.textContent?.trim()).toBe('Bibliothèque impossible à charger.');
  });
});
