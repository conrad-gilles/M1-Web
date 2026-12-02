import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpEventType, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { LibraryItem, LibraryPage } from '../../shared/models/library.model';
import { AuthService } from '../../shared/services/auth.service';
import { LocalFilesService } from '../../shared/services/local-files.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { VideoConverterService } from '../../shared/services/video-converter.service';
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
const film = (id: string, overrides: Partial<LibraryItem> = {}) =>
  item(id, { source: 'local', kind: 'video', duration: 5400, originalName: `${id}.mkv`, ...overrides });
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
  let converter: { toMp4: ReturnType<typeof vi.fn> };

  const root = () => fixture.nativeElement as HTMLElement;
  /** Requête de liste d'une section (`source=upload` ou `source=local`). */
  const listOf = (source: 'upload' | 'local') =>
    http.expectOne(
      (request) => request.method === 'GET' && request.url === '/api/library' && request.params.get('source') === source,
    );
  const answer = (request: TestRequest, body: LibraryPage) => {
    request.flush(body);
    fixture.detectChanges();
  };
  /** Répond aux deux listes du chargement. */
  const start = (cloud: LibraryItem[] = [], local: LibraryItem[] = []) => {
    answer(listOf('upload'), page(cloud));
    answer(listOf('local'), page(local));
  };
  const titlesIn = (section: string) =>
    Array.from(root().querySelectorAll(`.${section}-section .row b`)).map((b) => b.textContent);
  const fileInput = (index: number) => root().querySelectorAll<HTMLInputElement>('input[type=file]')[index];
  const pick = (input: HTMLInputElement, file: File) => {
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));
  };
  const flushPromises = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };

  beforeEach(() => {
    localStorage.clear();
    probe = vi.fn();
    converter = { toMp4: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: LocalFilesService, useValue: { probe } },
        { provide: VideoConverterService, useValue: converter },
      ],
    });
    TestBed.inject(AuthService).user.set({ id: 'u1', username: 'alex', displayName: 'Alex', avatarColor: 'teal', createdAt: '' });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(LibraryPageComponent);
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
    localStorage.clear();
    vi.useRealTimers();
  });

  it('deux sections : le cloud (avec l’espace utilisé) et les fichiers locaux', () => {
    start([item('a'), item('b', { kind: 'video', title: 'Vacances' })], [film('f', { title: 'Heat' })]);

    expect(titlesIn('cloud')).toEqual(['Titre a', 'Vacances']);
    expect(titlesIn('local')).toEqual(['Heat']);
    expect(root().querySelector('.cloud-section .section-head small')?.textContent).toContain('2 média(s) · 512.0 Mo');
    expect(root().querySelector('.usage small')?.textContent).toBe('512.0 Mo utilisés sur 2.0 Go');
    expect(root().querySelector<HTMLProgressElement>('.usage progress')?.value).toBe(25);
    expect(root().querySelector('.local-section .row small')?.textContent).toContain('Vidéo · 1:30:00');
  });

  it('vide, puis recherche sans résultat : le message le dit', () => {
    vi.useFakeTimers();
    start();
    expect(root().querySelector('.empty')?.textContent?.trim()).toBe('Rien ici pour l’instant.');

    const search = root().querySelector<HTMLInputElement>('input[type=search]')!;
    search.value = 'heat';
    search.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(300);
    const cloud = listOf('upload');
    expect(cloud.request.params.get('q')).toBe('heat');
    answer(cloud, page([]));
    answer(listOf('local'), page([]));

    expect(root().querySelector('.empty')?.textContent?.trim()).toBe('Aucun élément ne correspond à « heat ».');
  });

  it('envoi dans le cloud : titre sans extension, progression, puis message et liste relue', () => {
    start();
    pick(fileInput(0), new File(['abc'], 'chanson.mp3', { type: 'audio/mpeg' }));

    const upload = http.expectOne((request) => request.method === 'POST' && request.url === '/api/library');
    expect((upload.request.body as FormData).get('title')).toBe('chanson');
    upload.event({ type: HttpEventType.UploadProgress, loaded: 1, total: 4 });
    fixture.detectChanges();
    expect(root().querySelector('.message.loading progress')?.getAttribute('value')).toBe('25');
    expect(fileInput(1).disabled).toBe(true); // une action à la fois

    upload.flush(item('n', { title: 'chanson' }));
    fixture.detectChanges();
    expect(root().querySelector('.message.success')?.textContent?.trim()).toBe('« chanson » est dans votre bibliothèque.');
    answer(listOf('upload'), page([item('n', { title: 'chanson' })]));
    expect(titlesIn('cloud')).toEqual(['chanson']);
  });

  it('MKV : converti en MP4 avant l’envoi ; conversion ratée, rien n’est envoyé', async () => {
    start();
    converter.toMp4.mockRejectedValue(new Error('ffmpeg'));
    pick(fileInput(0), new File(['x'], 'film.mkv', { type: 'video/x-matroska' }));
    await flushPromises();
    fixture.detectChanges();

    expect(converter.toMp4).toHaveBeenCalled();
    expect(root().querySelector('.message.error')).not.toBeNull();
  });

  it('bibliothèque pleine : le message du serveur, traduit en anglais', () => {
    start();
    pick(fileInput(0), new File(['abc'], 'chanson.mp3', { type: 'audio/mpeg' }));
    http
      .expectOne((request) => request.method === 'POST' && request.url === '/api/library')
      .flush({ message: 'Bibliothèque pleine (2 Go par compte) : supprimez des éléments' }, { status: 413, statusText: 'Too Large' });
    TestBed.inject(I18nService).use('en');
    fixture.detectChanges();

    expect(root().querySelector('.message.error')?.textContent?.trim()).toBe('Library full (2 GB per account): delete some items');
  });

  it('fichier local : durée lue sur place, seules les métadonnées partent', async () => {
    start();
    probe.mockResolvedValue({ duration: 5400, kind: 'video' });
    pick(fileInput(1), new File(['x'.repeat(10)], 'heat.mkv', { type: 'video/x-matroska', lastModified: 1_700_000_000_000 }));
    await flushPromises();

    const request = http.expectOne({ method: 'POST', url: '/api/library/local' });
    expect(request.request.body).toEqual({
      title: 'heat',
      duration: 5400,
      kind: 'video',
      originalName: 'heat.mkv',
      mimeType: 'video/x-matroska',
      size: 10,
      lastModified: 1_700_000_000_000,
    });
    request.flush(film('l', { title: 'heat' }));
    fixture.detectChanges();

    expect(root().textContent).toContain('« heat » est dans votre bibliothèque (fichier local).');
    answer(listOf('local'), page([film('l', { title: 'heat' })]));
  });

  it('fichier local illisible : message, rien n’est envoyé', async () => {
    start();
    probe.mockRejectedValue(new Error('illisible'));
    pick(fileInput(1), new File(['?'], 'bizarre.xyz'));
    await flushPromises();
    fixture.detectChanges();

    expect(root().textContent).toContain('Ce fichier ne peut pas être lu par votre navigateur.');
  });

  it('renommer : nouveau titre demandé, PATCH, puis la section est relue', () => {
    start([item('a')]);
    vi.spyOn(window, 'prompt').mockReturnValue('  Le tube ');
    root().querySelector<HTMLButtonElement>('.cloud-section button[title="Renommer"]')!.click();

    const request = http.expectOne({ method: 'PATCH', url: '/api/library/a' });
    expect(request.request.body).toEqual({ title: 'Le tube' });
    request.flush(item('a', { title: 'Le tube' }));
    answer(listOf('upload'), page([item('a', { title: 'Le tube' })]));
    expect(titlesIn('cloud')).toEqual(['Le tube']);
  });

  it('renommer annulé ou inchangé : rien ne part', () => {
    start([item('a')]);
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue(null);
    root().querySelector<HTMLButtonElement>('.cloud-section button[title="Renommer"]')!.click();
    prompt.mockReturnValue('Titre a');
    root().querySelector<HTMLButtonElement>('.cloud-section button[title="Renommer"]')!.click();
    // http.verify() (afterEach) : aucune requête PATCH.
  });

  it('suppression : demande confirmation ; annulée, rien ne part ; confirmée, DELETE et section relue', () => {
    start([], [film('f', { title: 'Heat' })]);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const remove = () => root().querySelector<HTMLButtonElement>('.local-section button.danger')!.click();

    remove();
    expect(confirm).toHaveBeenCalledWith('Supprimer « Heat » ? Il disparaîtra aussi des salons où vous l’avez ajouté.');

    confirm.mockReturnValue(true);
    remove();
    http.expectOne({ method: 'DELETE', url: '/api/library/f' }).flush(null, { status: 204, statusText: 'No Content' });
    fixture.detectChanges();
    expect(root().querySelector('.message.success')?.textContent?.trim()).toBe('« Heat » a été supprimé.');
    answer(listOf('local'), page([]));
  });

  it('ajouter au salon : seulement dans un salon ; puis « Dans le salon »', () => {
    start([item('a')]);
    expect(root().querySelector('.cloud-section .btn-secondary')).toBeNull();

    TestBed.inject(RoomSessionService).open({
      room: { code: 'K7P2QX', participants: [], expiresAt: '2026-12-02T10:00:00.000Z' },
      participant: { id: 'p1', name: 'Alex' },
      token: 'jeton',
    });
    fixture.detectChanges();
    expect(root().querySelector('.room-chip')?.getAttribute('href')).toBe('/rooms/K7P2QX');
    root().querySelector<HTMLButtonElement>('.cloud-section .btn-secondary')!.click();
    http.expectOne({ method: 'POST', url: '/api/library/a/add-to-room' }).flush({ id: 'm1', title: 'Titre a' });
    fixture.detectChanges();

    expect(root().querySelector('.cloud-section .in-room')?.textContent).toContain('Dans le salon');
  });

  it('pagination par section : page suivante, puis retour quand la dernière page se vide', () => {
    answer(listOf('upload'), page([item('a')], { pages: 2, total: 11 }));
    answer(listOf('local'), page([]));

    root().querySelectorAll<HTMLButtonElement>('.cloud-section .pager button')[1].click();
    const second = listOf('upload');
    expect(second.request.params.get('page')).toBe('2');
    second.flush(page([], { page: 2, pages: 1, total: 10 }));
    expect(listOf('upload').request.params.get('page')).toBe('1');
  });

  it('chargement impossible : message d’erreur dans la section', () => {
    listOf('upload').flush({ message: 'Connexion requise' }, { status: 401, statusText: 'Unauthorized' });
    answer(listOf('local'), page([]));

    expect(root().querySelector('.cloud-section .message.error')?.textContent?.trim()).toBe('Connexion requise');
  });

  it('pied de page : déconnexion (retour à l’accueil), profil, suppression du compte sur la page du profil', () => {
    start();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const links = Array.from(root().querySelectorAll('.footer a')).map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/profile', '/profile#delete']);

    root().querySelector<HTMLButtonElement>('.footer button')!.click();
    http.expectOne({ method: 'POST', url: '/api/auth/logout' }).flush(null, { status: 204, statusText: 'No Content' });
    expect(navigate).toHaveBeenCalledWith(['/']);
    expect(TestBed.inject(AuthService).user()).toBeNull();
  });
});
