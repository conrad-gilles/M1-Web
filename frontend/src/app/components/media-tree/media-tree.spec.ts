import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Media } from '../../shared/models/media.model';
import { P2pError } from '../../shared/p2p/p2p-transfer';
import { P2pService } from '../../shared/p2p/p2p.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { SYNC_SOCKET_FACTORY, SyncService } from '../../shared/services/sync.service';
import { FakeSyncSocket } from '../../shared/testing/fake-sync-socket';
import { MediaTreeComponent } from './media-tree';

const media = (id: string, overrides: Partial<Media> = {}): Media => ({
  id,
  source: 'upload',
  duration: 60,
  folder: null,
  owner: null,
  addedBy: { id: 'alex', name: 'Alex' },
  kind: 'video',
  title: id,
  originalName: id,
  mimeType: 'video/mp4',
  size: 1,
  createdAt: '2026-12-01T10:00:00.000Z',
  ...overrides,
});

describe('MediaTreeComponent', () => {
  let fixture: ComponentFixture<MediaTreeComponent>;
  let http: HttpTestingController;
  let socket: FakeSyncSocket;
  let snackBar: { open: ReturnType<typeof vi.fn> };
  let confirmSpy: ReturnType<typeof vi.spyOn>;

  const root = () => fixture.nativeElement as HTMLElement;
  const rows = () =>
    Array.from(root().querySelectorAll('.row')).map((row) =>
      row.querySelector('.label')?.textContent?.replace(/\s+/g, ' ').trim(),
    );
  /** Bouton par son texte (ou, pour une ligne de l'arborescence, par son nom). */
  const button = (label: string) =>
    Array.from(root().querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      (b.querySelector('.label') ?? b).textContent?.trim().startsWith(label),
    )!;

  const create = (items: Media[]) => {
    fixture = TestBed.createComponent(MediaTreeComponent);
    http.expectOne('/api/media/all').flush(items);
    fixture.detectChanges();
  };

  beforeEach(() => {
    socket = new FakeSyncSocket();
    snackBar = { open: vi.fn() };
    confirmSpy = vi.spyOn(globalThis, 'confirm').mockReturnValue(true);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: SYNC_SOCKET_FACTORY, useValue: () => socket },
        { provide: MatSnackBar, useValue: snackBar },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(RoomSessionService).open({
      room: { code: 'K7P2QX', participants: [], expiresAt: '2026-12-02T10:00:00.000Z' },
      participant: { id: 'alex', name: 'Alex' },
      token: 'jeton',
    });
    TestBed.inject(SyncService).participants.set([
      { id: 'alex', name: 'Alex' },
      { id: 'sam', name: 'Sam' },
    ]);
  });

  afterEach(() => {
    http.verify();
    confirmSpy.mockRestore();
  });

  it('affiche une branche par participant, avec ses dossiers et ses fichiers', () => {
    create([media('film'), media('ep1', { folder: 'Série', originalName: 'ep1.mkv', title: 'ep1.mkv' })]);

    expect(rows()).toEqual(['Alex (vous)', 'Série', 'ep1.mkv', 'film', 'Sam']);
    expect(root().textContent).toContain('en ligne');
    expect(root().textContent).toContain('Aucun fichier partagé.'); // Sam
  });

  it('un clic sur un fichier le lance pour tout le salon ; le fichier joué est mis en avant', () => {
    create([media('film')]);
    const chosen: Media[] = [];
    fixture.componentInstance.selected.subscribe((item) => chosen.push(item));
    fixture.componentRef.setInput('activeMediaId', 'film');
    fixture.detectChanges();

    root().querySelector<HTMLButtonElement>('.row.file')!.click();

    expect(chosen.map((item) => item.id)).toEqual(['film']);
    expect(root().querySelector('.row.file')!.classList.contains('active')).toBe(true);
  });

  it('partage direct d’un participant parti : grisé, impossible à lancer', () => {
    create([media('direct', { source: 'p2p', owner: { id: 'lou', name: 'Lou' }, addedBy: { id: 'lou', name: 'Lou' } })]);

    const file = root().querySelector<HTMLButtonElement>('.row.file')!;
    expect(file.disabled).toBe(true);
    expect(file.textContent).toContain('indisponible');
  });

  it('tout replier, déplier une branche, tout déplier', () => {
    create([media('ep1', { folder: 'Série', originalName: 'ep1.mkv', title: 'ep1.mkv' })]);

    button('Tout replier').click();
    fixture.detectChanges();
    expect(rows()).toEqual(['Alex (vous)', 'Sam']);

    button('Alex').click(); // la branche d'Alex seulement
    fixture.detectChanges();
    expect(rows()).toEqual(['Alex (vous)', 'Série', 'Sam']);

    button('Tout déplier').click();
    fixture.detectChanges();
    expect(rows()).toEqual(['Alex (vous)', 'Série', 'ep1.mkv', 'Sam']);
  });

  it('recherche : seuls les fichiers qui correspondent, branches dépliées', () => {
    create([media('film'), media('ep1', { folder: 'Série', originalName: 'ep1.mkv', title: 'ep1.mkv' })]);
    button('Tout replier').click();

    const search = root().querySelector<HTMLInputElement>('input.search')!;
    search.value = 'EP1';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(rows()).toEqual(['Alex (vous)', 'Série', 'ep1.mkv']);
    search.value = 'zzz';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(root().textContent).toContain('Aucun fichier ne correspond.');
  });

  it('un média ajouté ou supprimé dans le salon : l’arborescence se recharge', () => {
    create([]);
    expect(root().textContent).toContain('Aucun fichier partagé.');

    TestBed.inject(SyncService).connect('jeton');
    socket.receive('media:changed');
    http.expectOne('/api/media/all').flush([media('nouveau')]);
    fixture.detectChanges();

    expect(rows()).toContain('nouveau');
  });
  describe('informations et actions de chaque fichier', () => {
    const fileRow = (title: string) =>
      Array.from(root().querySelectorAll<HTMLElement>('.file-row')).find((row) => row.textContent?.includes(title))!;

    it('ligne d’informations : format, taille et date (envoyé) ; durée (local)', () => {
      create([
        media('film', { size: 3 * 1024 * 1024 }),
        media('soir', { source: 'local', kind: 'video', duration: 5423.48, title: 'Film du soir' }),
      ]);

      expect(fileRow('film').querySelector('.meta')?.textContent).toBe('MP4 · 3.0 Mo · 1 déc. 2026');
      expect(fileRow('Film du soir').querySelector('.meta')?.textContent).toBe('Vidéo · 1:30:23');
      expect(fileRow('Film du soir').querySelector('.tag.local')?.textContent).toContain('local');
    });

    it('le fichier joué porte le badge « Dans le lecteur »', () => {
      create([media('film')]);
      fixture.componentRef.setInput('activeMediaId', 'film');
      fixture.detectChanges();

      expect(fileRow('film').classList.contains('active')).toBe(true);
      expect(fileRow('film').querySelector('.badge')?.textContent).toContain('Dans le lecteur');
    });

    it('télécharge un média envoyé sous son nom d’origine ; pas de bouton pour son propre fichier local', () => {
      create([media('a', { originalName: 'a.mp3' }), media('loc', { source: 'local' })]);
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

      expect(fileRow('loc').querySelector('button.download')).toBeNull();
      const download = fileRow('a').querySelector<HTMLButtonElement>('button.download')!;
      expect(download.getAttribute('aria-label')).toContain('quota gratuit de 1 Go de téléchargement par jour');
      download.click();
      http.expectOne('/api/media/a/download').flush({ url: '/api/media/a/stream?token=t', expiresAt: '' });

      expect(click).toHaveBeenCalledTimes(1);
      const link = click.mock.contexts[0] as HTMLAnchorElement;
      expect(link.getAttribute('href')).toBe('/api/media/a/stream?token=t');
      expect(link.download).toBe('a.mp3');
      click.mockRestore();
    });

    it('fichier d’un autre participant connecté : téléchargement direct depuis son appareil', async () => {
      const SAM = { id: 'sam', name: 'Sam' };
      const download = vi.spyOn(TestBed.inject(P2pService), 'download').mockResolvedValue(undefined);
      create([media('p', { source: 'p2p', owner: SAM, addedBy: SAM })]);

      const button = fileRow('p').querySelector<HTMLButtonElement>('button.download.p2p')!;
      expect(button.getAttribute('aria-label')).toContain('directement depuis l’appareil de Sam');
      button.click();
      await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
      expect(download.mock.calls[0][0]).toMatchObject({ id: 'p' });
      expect(snackBar.open.mock.calls.at(-1)![0]).toContain('Téléchargement de « p » depuis l’appareil de Sam');
    });

    it('le fichier n’est plus ouvert chez l’autre : explication', async () => {
      const SAM = { id: 'sam', name: 'Sam' };
      vi.spyOn(TestBed.inject(P2pService), 'download').mockRejectedValue(new P2pError('not-shared'));
      create([media('p', { source: 'p2p', owner: SAM, addedBy: SAM })]);

      fileRow('p').querySelector<HTMLButtonElement>('button.download.p2p')!.click();
      await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
      expect(snackBar.open.mock.calls.at(-1)![0]).toContain('Sam n’a plus ce fichier ouvert');
    });

    it('supprimer : confirmation, DELETE /api/media/:id, message, rechargement', () => {
      create([media('a', { title: 'Blues' }), media('b')]);
      const remove = fileRow('Blues').querySelector<HTMLButtonElement>('button.danger')!;
      expect(remove.getAttribute('aria-label')).toBe('Supprimer Blues');

      remove.click();
      const request = http.expectOne('/api/media/a');
      expect(request.request.method).toBe('DELETE');
      expect(fixture.componentInstance.deletingId()).toBe('a');
      request.flush(null, { status: 204, statusText: 'No Content' });

      expect(fixture.componentInstance.deletingId()).toBeNull();
      expect(snackBar.open).toHaveBeenCalledWith('« Blues » a été supprimé.', 'OK', expect.anything());
      http.expectOne('/api/media/all').flush([media('b')]);
    });

    it('confirmation refusée : rien n’est envoyé ; un second clic pendant une suppression est ignoré', () => {
      create([media('a'), media('b')]);
      confirmSpy.mockReturnValueOnce(false);
      fixture.componentInstance.remove(media('a'));
      expect(fixture.componentInstance.deletingId()).toBeNull();

      fixture.componentInstance.remove(media('a'));
      fixture.componentInstance.remove(media('b'));
      http.expectOne((req) => req.method === 'DELETE').flush(null, { status: 204, statusText: 'No Content' });
      http.expectOne('/api/media/all').flush([]);
      expect(confirmSpy).toHaveBeenCalledTimes(2);
    });

    it('404 : déjà supprimé par quelqu’un d’autre → message et rechargement ; autre erreur : message du serveur', () => {
      create([media('a'), media('b')]);

      fixture.componentInstance.remove(media('a'));
      http.expectOne('/api/media/a').flush({ message: 'Piste inconnue' }, { status: 404, statusText: 'Not Found' });
      expect(snackBar.open).toHaveBeenCalledWith(expect.stringContaining("n'existe plus"), 'OK', expect.anything());
      http.expectOne('/api/media/all').flush([media('b')]);

      fixture.componentInstance.remove(media('b'));
      http.expectOne('/api/media/b').flush({ message: 'Erreur interne' }, { status: 500, statusText: 'Server Error' });
      expect(snackBar.open).toHaveBeenLastCalledWith('Erreur interne', 'OK', expect.anything());
    });
  });
});
