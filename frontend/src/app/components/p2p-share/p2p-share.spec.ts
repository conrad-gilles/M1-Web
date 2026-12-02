import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Media } from '../../shared/models/media.model';
import { P2pService } from '../../shared/p2p/p2p.service';
import { LocalFilesService } from '../../shared/services/local-files.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { P2pShareComponent } from './p2p-share';

const shared = (): Media => ({
  id: 'p1',
  source: 'p2p',
  duration: 7322.5,
  folder: null,
  owner: { id: 'alex', name: 'Alex' },
  kind: 'video',
  title: 'Film en 4K',
  originalName: 'film.mkv',
  mimeType: 'video/x-matroska',
  size: 3,
  createdAt: '2026-11-25T10:00:00.000Z',
});

describe('P2pShareComponent', () => {
  let fixture: ComponentFixture<P2pShareComponent>;
  let component: P2pShareComponent;
  let http: HttpTestingController;
  let probe: ReturnType<typeof vi.spyOn>;
  let p2p: P2pService;

  const root = () => fixture.nativeElement as HTMLElement;
  const choose = async (file: File) => {
    await component.choose({ target: { files: [file] } } as unknown as Event);
    fixture.detectChanges();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    probe = vi.spyOn(TestBed.inject(LocalFilesService), 'probe');
    p2p = TestBed.inject(P2pService);
    fixture = TestBed.createComponent(P2pShareComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('explique le partage direct et ses limites (avertissement permanent)', () => {
    expect(root().querySelector('.message.warning.note')?.textContent).toContain('débit d’envoi');
    expect(root().querySelector('label.dropzone input[type="file"]:not([webkitdirectory])')).not.toBeNull();
    expect(root().textContent).toContain('Gardez cette page ouverte');
    expect(root().textContent).toContain('débit d’envoi pour chaque spectateur');
    expect(root().textContent).toContain('la connexion directe est impossible');
  });

  it('choisir le fichier suffit : déclaré (métadonnées seulement), il reste sur cet appareil', async () => {
    probe.mockResolvedValue({ duration: 7322.5, kind: 'video' });
    const file = new File(['abc'], 'film.mkv', { type: 'video/x-matroska' });
    const emitted: Media[] = [];
    component.shared.subscribe((media) => emitted.push(media));
    component.title.setValue('Film en 4K'); // titre à remplir avant de choisir le fichier
    expect(Array.from(root().querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Partager')).toBe(false);

    await choose(file);
    const request = http.expectOne('/api/media/p2p');
    expect(request.request.body).toEqual({
      title: 'Film en 4K',
      duration: 7322.5,
      kind: 'video',
      originalName: 'film.mkv',
      mimeType: 'video/x-matroska',
      size: 3,
    });
    request.flush(shared());
    fixture.detectChanges();

    expect(p2p.sharedFile('p1')).toBe(file);
    expect(root().textContent).toContain('« Film en 4K » est partagé en direct depuis votre appareil.');
    expect(emitted.map((media) => media.id)).toEqual(['p1']);
  });

  describe('dossier entier', () => {
    const inFolder = (relativePath: string, type = 'video/mp4') => {
      const file = new File(['x'], relativePath.split('/').pop()!, { type });
      Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
      return file;
    };
    const entry = (originalName: string, overrides: Partial<Media> = {}): Media => ({
      ...shared(),
      id: `room-${originalName}`,
      folder: 'Ma série',
      originalName,
      title: originalName,
      duration: 1500,
      owner: { id: 'alex', name: 'Alex' },
      ...overrides,
    });

    beforeEach(() => {
      TestBed.inject(RoomSessionService).open({
        room: { code: 'K7P2QX', participants: [], expiresAt: '2026-12-01T10:00:00.000Z' },
        participant: { id: 'alex', name: 'Alex' },
        token: 'jeton',
      });
      probe.mockImplementation(async (file: File) => {
        if (file.name === 'cassé.mp4') throw new Error('illisible');
        return { duration: 1500, kind: 'video' };
      });
    });

    it('partage chaque fichier audio ou vidéo du dossier, sans rien envoyer', async () => {
      const files = [
        inFolder('Ma série/ep01.mp4'),
        inFolder('Ma série/Saison 2/ep02.mp4'),
        inFolder('Ma série/cassé.mp4'),
        inFolder('Ma série/notes.txt', 'text/plain'),
      ];
      const emitted: Media[] = [];
      component.shared.subscribe((media) => emitted.push(media));

      const pending = component.chooseFolder({ target: { files, value: 'x' } } as unknown as Event);
      (await vi.waitFor(() => http.expectOne((req) => req.url === '/api/media/folder'))).flush([]);
      const declare = await vi.waitFor(() => http.expectOne('/api/media/p2p-folder'));
      expect(declare.request.body).toEqual({
        folder: 'Ma série',
        items: [
          { originalName: 'ep01.mp4', duration: 1500, kind: 'video', mimeType: 'video/mp4', size: 1 },
          { originalName: 'Saison 2/ep02.mp4', duration: 1500, kind: 'video', mimeType: 'video/mp4', size: 1 },
        ],
      });
      declare.flush([entry('ep01.mp4'), entry('Saison 2/ep02.mp4')]);
      await pending;
      fixture.detectChanges();

      expect(p2p.sharedFile('room-ep01.mp4')?.name).toBe('ep01.mp4');
      expect(p2p.sharedFile('room-Saison 2/ep02.mp4')?.name).toBe('ep02.mp4');
      const text = root().textContent ?? '';
      expect(text).toContain('Dossier « Ma série » : 2 fichier(s) partagé(s) en direct, dont 2 ajouté(s) au salon.');
      expect(text).toContain('Illisibles par ce navigateur : cassé.mp4');
      expect(emitted.map((media) => media.id)).toEqual(['room-ep01.mp4']);
    });

    it('dossier déjà partagé par moi (page rechargée) : repartagé sans doublon dans le salon', async () => {
      const pending = component.chooseFolder({
        target: { files: [inFolder('Ma série/ep01.mp4'), inFolder('Ma série/bonus.mp4')], value: 'x' },
      } as unknown as Event);
      (await vi.waitFor(() => http.expectOne((req) => req.url === '/api/media/folder'))).flush([
        entry('ep01.mp4'), // à moi : repris
        entry('bonus.mp4', { owner: { id: 'sam', name: 'Sam' } }), // à quelqu'un d'autre : pas à moi
      ]);
      const declare = await vi.waitFor(() => http.expectOne('/api/media/p2p-folder'));
      expect(declare.request.body.items.map((item: { originalName: string }) => item.originalName)).toEqual([
        'bonus.mp4',
      ]);
      declare.flush([entry('bonus.mp4', { id: 'mon-bonus' })]);
      await pending;
      fixture.detectChanges();

      expect(p2p.sharedFile('room-ep01.mp4')?.name).toBe('ep01.mp4');
      expect(p2p.sharedFile('mon-bonus')?.name).toBe('bonus.mp4');
      expect(root().textContent).toContain('2 fichier(s) partagé(s) en direct, dont 1 ajouté(s) au salon');
    });

    it('tout est déjà partagé par moi : aucune déclaration, seulement le repartage', async () => {
      const pending = component.chooseFolder({
        target: { files: [inFolder('Ma série/ep01.mp4')], value: 'x' },
      } as unknown as Event);
      (await vi.waitFor(() => http.expectOne((req) => req.url === '/api/media/folder'))).flush([entry('ep01.mp4')]);
      await pending;

      http.expectNone('/api/media/p2p-folder');
      expect(p2p.sharedFile('room-ep01.mp4')?.name).toBe('ep01.mp4');
    });

    it('erreur du serveur : message clair, rien de partagé', async () => {
      const pending = component.chooseFolder({
        target: { files: [inFolder('Ma série/ep01.mp4')], value: 'x' },
      } as unknown as Event);
      (await vi.waitFor(() => http.expectOne((req) => req.url === '/api/media/folder'))).flush([]);
      (await vi.waitFor(() => http.expectOne('/api/media/p2p-folder'))).flush(
        { message: 'Nom du dossier requis (200 caractères maximum)' },
        { status: 400, statusText: 'Bad Request' },
      );
      await pending;
      fixture.detectChanges();

      expect(root().querySelector('[role="alert"]')?.textContent).toContain('Nom du dossier requis');
    });
  });

  it('fichier illisible : rien n’est partagé', async () => {
    probe.mockRejectedValue(new Error('illisible'));

    await choose(new File(['x'], 'film.wmv'));

    expect(root().querySelector('[role="alert"]')?.textContent).toContain('ne sait pas lire ce fichier');
    http.expectNone('/api/media/p2p');
  });
});
