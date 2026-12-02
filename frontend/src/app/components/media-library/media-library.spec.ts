import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpEventType, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Media } from '../../shared/models/media.model';
import { AuthService } from '../../shared/services/auth.service';
import { VideoConverterService } from '../../shared/services/video-converter.service';
import { provideRouter } from '@angular/router';
import { MediaLibraryComponent } from './media-library';

const track = (id: string, title = `Morceau ${id}`): Media => ({
  id,
  source: 'upload',
  duration: null,
  folder: null,
  owner: null,
  kind: 'audio',
  title,
  originalName: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 2048,
  createdAt: '2026-10-01T10:00:00.000Z',
});

describe('MediaLibraryComponent', () => {
  let fixture: ComponentFixture<MediaLibraryComponent>;
  let component: MediaLibraryComponent;
  let http: HttpTestingController;
  let converter: { toMp4: ReturnType<typeof vi.fn> };

  /** Crée le composant : il n'envoie aucune requête (la liste est dans l'arborescence). */
  const create = () => {
    fixture = TestBed.createComponent(MediaLibraryComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  };

  beforeEach(() => {
    localStorage.clear();
    converter = { toMp4: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideRouter([]),
        provideHttpClientTesting(),
        // Le vrai convertisseur charge FFmpeg (WebAssembly) : testé de bout en bout.
        { provide: VideoConverterService, useValue: converter },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    localStorage.clear();
  });

  describe('onglets « Ajouter un média »', () => {
    const tabs = () =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const panel = (id: string) =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`#panel-${id}`)!;

    it('affiche trois onglets, « Envoyer » sélectionné par défaut', () => {
      create();

      expect(tabs().map((tab) => tab.textContent?.trim())).toEqual([
        'Envoyer',
        'Fichier local',
        'En direct (P2P)',
      ]);
      expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
      expect(panel('upload').hidden).toBe(false);
      expect(panel('local').hidden).toBe(true);
      expect(panel('p2p').hidden).toBe(true);
    });

    it('un clic sur un onglet affiche seulement son panneau', () => {
      create();

      tabs()[2].click();
      fixture.detectChanges();

      expect(component.tab()).toBe('p2p');
      expect(tabs()[2].getAttribute('aria-selected')).toBe('true');
      expect(tabs()[0].getAttribute('aria-selected')).toBe('false');
      expect(panel('upload').hidden).toBe(true);
      expect(panel('p2p').hidden).toBe(false);
      expect(panel('p2p').querySelector('app-p2p-share')).not.toBeNull();

      tabs()[1].click();
      fixture.detectChanges();
      expect(panel('local').hidden).toBe(false);
      expect(panel('local').querySelector('app-local-media')).not.toBeNull();
    });
  });

  describe('onglet « Mon compte » et case « Garder » (compte facultatif)', () => {
    const root = () => fixture.nativeElement as HTMLElement;
    const labels = () => Array.from(root().querySelectorAll('[role="tab"]')).map((tab) => tab.textContent?.trim());
    const libraryList = () => http.expectOne((req) => req.method === 'GET' && req.url === '/api/library');
    const emptyLibrary = { items: [], page: 1, limit: 5, total: 0, pages: 1, usedBytes: 0, quotaBytes: 1 };
    const login = () =>
      TestBed.inject(AuthService).user.set({ id: 'u1', username: 'alex', displayName: 'Alex', avatarColor: 'teal', createdAt: '' });
    /** Connecté avant l'ouverture : l'onglet « Mon compte » lit la bibliothèque. */
    const createLoggedIn = () => {
      login();
      create();
      libraryList().flush(emptyLibrary);
      fixture.detectChanges();
    };

    it('sans compte : ni onglet « Mon compte », ni case « Garder »', () => {
      create();
      expect(labels()).not.toContain('Mon compte');
      expect(root().querySelector('#panel-account')).toBeNull();
      expect(root().querySelector('.keep')).toBeNull();
    });

    it('connecté : un quatrième onglet et la case « Garder » (décochée) ; à la déconnexion, retour à « Envoyer »', () => {
      createLoggedIn();
      expect(labels()).toEqual(['Envoyer', 'Fichier local', 'En direct (P2P)', 'Mon compte']);
      expect(root().querySelector('.keep')?.textContent?.trim()).toBe('Garder aussi dans ma bibliothèque');
      expect(component.keep.value).toBe(false);

      component.tab.set('account');
      fixture.detectChanges();
      const panel = root().querySelector<HTMLElement>('#panel-account')!;
      expect(panel.hidden).toBe(false);
      expect(panel.querySelector('app-account-tab')).not.toBeNull();

      TestBed.inject(AuthService).user.set(null);
      fixture.detectChanges();
      expect(component.activeTab()).toBe('upload');
      expect(root().querySelector('#panel-account')).toBeNull();
    });

    it('« Garder » cochée : envoi dans la bibliothèque, puis ajout au salon, sans /api/media', () => {
      createLoggedIn();
      component.file = new File(['abc'], 'song.mp3', { type: 'audio/mpeg' });
      component.title.setValue('Mon titre');
      component.keep.setValue(true);

      component.upload();
      const upload = http.expectOne((req) => req.method === 'POST' && req.url === '/api/library');
      expect((upload.request.body as FormData).get('title')).toBe('Mon titre');
      upload.event({ type: HttpEventType.UploadProgress, loaded: 1, total: 2 });
      expect(component.uploadState()).toEqual({ status: 'uploading', percent: 50 });
      upload.flush({ id: 'l1', title: 'Mon titre' });

      http.expectOne({ method: 'POST', url: '/api/library/l1/add-to-room' }).flush(track('m1', 'Mon titre'));
      expect(component.uploadState()).toEqual({ status: 'success', title: 'Mon titre' });
      libraryList().flush(emptyLibrary); // l'onglet « Mon compte » est relu
      // http.verify() (afterEach) : aucune requête vers /api/media en POST.
    });

    it('« Garder » non cochée : envoi normal au salon', () => {
      createLoggedIn();
      component.file = new File(['abc'], 'song.mp3', { type: 'audio/mpeg' });

      component.upload();
      http.expectOne((req) => req.method === 'POST' && req.url === '/api/media').flush(track('m2'));
    });

    it('« Garder » : bibliothèque pleine, message du serveur, formulaire rendu', () => {
      createLoggedIn();
      component.file = new File(['abc'], 'song.mp3', { type: 'audio/mpeg' });
      component.keep.setValue(true);

      component.upload();
      http
        .expectOne((req) => req.method === 'POST' && req.url === '/api/library')
        .flush(
          { message: 'Bibliothèque pleine (2 Go par compte) : supprimez des éléments' },
          { status: 413, statusText: 'Payload Too Large' },
        );

      expect(component.uploadState()).toEqual({
        status: 'error',
        message: 'Bibliothèque pleine (2 Go par compte) : supprimez des éléments',
      });
      expect(component.title.enabled).toBe(true);
    });
  });

  describe('upload', () => {
    const audioFile = () => new File(['abc'], 'song.mp3', { type: 'audio/mpeg' });
    const postRequest = () => http.expectOne((req) => req.method === 'POST' && req.url === '/api/media');

    it('commence à idle', () => {
      create();
      expect(component.uploadState()).toEqual({ status: 'idle' });
    });

    it('met à jour le pourcentage, désactive le formulaire et bloque une seconde soumission', () => {
      create();
      component.file = audioFile();
      component.title.setValue('Mon titre');

      component.upload();
      expect(component.uploadState()).toEqual({ status: 'uploading', percent: 0 });
      expect(component.title.disabled).toBe(true);

      const request = postRequest();
      request.event({ type: HttpEventType.UploadProgress, loaded: 50, total: 200 });
      fixture.detectChanges();
      expect(component.uploadState()).toEqual({ status: 'uploading', percent: 25 });

      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelector('progress')?.getAttribute('value')).toBe('25');
      expect(root.querySelector<HTMLInputElement>('input[type="file"]')?.disabled).toBe(true);

      component.upload(); // ignoré : une seconde requête ferait échouer http.verify()
      request.flush(track('new', 'Mon titre'));
    });

    it('barre indéterminée quand la taille totale est inconnue', () => {
      create();
      component.file = audioFile();

      component.upload();
      const request = postRequest();
      request.event({ type: HttpEventType.UploadProgress, loaded: 10 });

      expect(component.uploadState()).toEqual({ status: 'uploading', percent: null });
      request.flush(track('new'));
    });

    it('succès : état success, formulaire vidé', () => {
      create();
      component.file = audioFile();
      component.title.setValue('Mon titre');

      component.upload();
      const request = postRequest();
      expect(request.request.reportProgress).toBe(true);
      expect((request.request.body as FormData).get('title')).toBe('Mon titre');
      request.flush(track('new', 'Mon titre'));

      expect(component.uploadState()).toEqual({ status: 'success', title: 'Mon titre' });
      expect(component.uploadSuccess()).toContain('Mon titre');
      expect(component.file).toBeUndefined();
      expect(component.title.value).toBe('');
      expect(component.title.enabled).toBe(true);
    });

    it('échec : état error avec le message du serveur, formulaire réactivé', () => {
      create();
      component.file = audioFile();

      component.upload();
      postRequest().flush({ message: 'Format de média non accepté' }, { status: 400, statusText: 'Bad Request' });
      fixture.detectChanges();

      expect(component.uploadState()).toEqual({ status: 'error', message: 'Format de média non accepté' });
      expect(component.title.enabled).toBe(true);
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('Format de média non accepté');

      // Un nouvel essai est possible après l'échec.
      component.upload();
      postRequest().flush(track('ok'));
    });

    it('envoie le titre par défaut (nom du fichier) quand le titre est vide', () => {
      create();
      component.file = audioFile();

      component.upload();
      const request = postRequest();

      expect((request.request.body as FormData).get('title')).toBe('song.mp3');
      request.flush(track('new'));
    });

    describe('vidéo MOV/AVI/MKV convertie avant l’envoi', () => {
      const mkv = () => new File(['matroska'], 'Vacances.mkv', { type: 'video/x-matroska' });
      const mp4 = (size = 3) => {
        const file = new File(['mp4'], 'Vacances.mp4', { type: 'video/mp4' });
        Object.defineProperty(file, 'size', { value: size });
        return file;
      };
      /** Laisse se terminer la promesse de conversion. */
      const settle = () => new Promise((resolve) => setTimeout(resolve));

      it('n’appelle pas le convertisseur pour un fichier déjà lisible', () => {
        create();
        component.file = audioFile();

        component.upload();

        expect(converter.toMp4).not.toHaveBeenCalled();
        postRequest().flush(track('new'));
      });

      it('convertit, affiche la progression, puis envoie le MP4', async () => {
        create();
        let reportProgress!: (percent: number) => void;
        let finish!: (file: File) => void;
        converter.toMp4.mockImplementation((_file: File, onProgress: (percent: number) => void) => {
          reportProgress = onProgress;
          return new Promise<File>((resolve) => (finish = resolve));
        });
        component.file = mkv();

        component.upload();
        fixture.detectChanges();
        const root = fixture.nativeElement as HTMLElement;
        expect(component.uploadState()).toEqual({ status: 'converting', percent: null });
        expect(root.textContent).toContain('chargement du convertisseur');
        expect(root.querySelector<HTMLInputElement>('input[type="file"]')?.disabled).toBe(true);

        reportProgress(40);
        fixture.detectChanges();
        expect(component.uploadState()).toEqual({ status: 'converting', percent: 40 });
        expect(root.querySelector('progress')?.getAttribute('value')).toBe('40');

        component.upload(); // ignoré pendant la conversion
        expect(converter.toMp4).toHaveBeenCalledTimes(1);

        finish(mp4());
        await settle();
        const request = postRequest();
        const sent = (request.request.body as FormData).get('file') as File;
        expect(sent.name).toBe('Vacances.mp4');
        expect(sent.type).toBe('video/mp4');
        // Le titre par défaut reste le nom choisi par l'utilisateur.
        expect((request.request.body as FormData).get('title')).toBe('Vacances.mkv');
        request.flush(track('new'));
        expect(component.uploadState()).toEqual({ status: 'success', title: 'Morceau new' });
      });

      it('échec de conversion : message clair, rien n’est envoyé, nouvel essai possible', async () => {
        create();
        converter.toMp4.mockRejectedValue(new Error('FFmpeg a échoué (code 1)'));
        component.file = mkv();

        component.upload();
        await settle();
        fixture.detectChanges();

        expect(component.uploadState()).toEqual({
          status: 'error',
          message: 'Conversion impossible : ce fichier vidéo est illisible ou utilise un format non pris en charge.',
        });
        expect(component.title.enabled).toBe(true);
        expect(component.busy()).toBe(false);
      });

      it('envoie un résultat de plus de 25 Mo : aucune limite de taille', async () => {
        create();
        converter.toMp4.mockResolvedValue(mp4(30 * 1024 * 1024));
        component.file = mkv();

        component.upload();
        await settle();

        const request = postRequest();
        expect(((request.request.body as FormData).get('file') as File).size).toBe(30 * 1024 * 1024);
        request.flush(track('new'));
      });
    });

    it("n'envoie rien sans fichier choisi", () => {
      create();

      component.upload();

      expect(component.uploadState()).toEqual({ status: 'idle' });
    });

    it('choisir le fichier suffit : l’envoi part aussitôt, avec le titre déjà saisi', () => {
      create();
      component.title.setValue('Mon titre');
      expect((fixture.nativeElement as HTMLElement).querySelector('button.send')).toBeNull(); // plus de bouton « Envoyer »
      const file = audioFile();

      component.choose({ target: { files: [file], value: 'song.mp3' } } as unknown as Event);

      const request = postRequest();
      const body = request.request.body as FormData;
      expect(body.get('file')).toBe(file);
      expect(body.get('title')).toBe('Mon titre');
      request.flush(track('new', 'Mon titre'));
    });

    it('rejette un fichier invalide avant tout appel HTTP', () => {
      create();
      const input = { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })], value: 'notes.txt' };

      component.choose({ target: input } as unknown as Event);

      expect(component.file).toBeUndefined();
      expect(component.fileError()).toContain('Format non supporté');
      expect(input.value).toBe('');
      // http.verify() (afterEach) garantit qu'aucune requête n'est partie
    });
  });

  describe('filtre et validation', () => {
    /** Choisit un fichier sans lancer l'envoi qui suit (testé dans « upload »). */
    const pick = (event: Event) => {
      vi.spyOn(component, 'upload').mockImplementation(() => undefined);
      component.choose(event);
    };

    it('accepte un fichier de plus de 25 Mo sans avertissement (moins de 1 Go)', () => {
      create();
      const big = new File(['x'], 'long.mp4', { type: 'video/mp4' });
      Object.defineProperty(big, 'size', { value: 300 * 1024 * 1024 });

      pick({ target: { files: [big], value: 'long.mp4' } } as unknown as Event);

      expect(component.fileError()).toBe('');
      expect(component.fileWarning()).toBe('');
      expect(component.file?.name).toBe('long.mp4');
    });

    it('avertit sans bloquer à partir de 1 Go (quota de lecture gratuit)', () => {
      create();
      const huge = new File(['x'], 'film.mp4', { type: 'video/mp4' });
      Object.defineProperty(huge, 'size', { value: 1.5 * 1024 ** 3 });

      pick({ target: { files: [huge], value: 'film.mp4' } } as unknown as Event);
      fixture.detectChanges();

      const root = fixture.nativeElement as HTMLElement;
      expect(component.file?.name).toBe('film.mp4');
      expect(root.querySelector('#panel-upload .message.warning')?.textContent).toContain(
        'Fichier de 1.5 Go : le stockage gratuit ne permet que 1 Go de lecture par jour',
      );
      expect(component.upload).toHaveBeenCalled(); // l'envoi part quand même
    });

    it('le serveur plein (507) affiche son message clair', () => {
      create();
      component.file = new File(['abc'], 'song.mp3', { type: 'audio/mpeg' });

      component.upload();
      http
        .expectOne((req) => req.method === 'POST' && req.url === '/api/media')
        .flush(
          { message: 'Espace de stockage gratuit épuisé : supprimez des médias du salon ou réessayez plus tard.' },
          { status: 507, statusText: 'Insufficient Storage' },
        );
      fixture.detectChanges();

      expect((fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')?.textContent).toContain(
        'Espace de stockage gratuit épuisé',
      );
      expect(component.title.enabled).toBe(true);
    });

    it('accepte un fichier sans type MIME grâce à son extension', () => {
      create();
      const input = { files: [new File(['x'], 'piste.m4a', { type: '' })], value: 'piste.m4a' };

      pick({ target: input } as unknown as Event);

      expect(component.fileError()).toBe('');
      expect(component.file?.name).toBe('piste.m4a');
    });

    it('accepte une vidéo MP4', () => {
      create();
      const input = { files: [new File(['x'], 'clip.mp4', { type: 'video/mp4' })], value: 'clip.mp4' };

      pick({ target: input } as unknown as Event);

      expect(component.fileError()).toBe('');
      expect(component.file?.name).toBe('clip.mp4');
    });

    it('accepte une vidéo MOV/AVI/MKV de plus de 25 Mo : elle sera convertie', () => {
      create();
      const avi = new File(['x'], 'film.avi', { type: 'video/x-msvideo' });
      Object.defineProperty(avi, 'size', { value: 80 * 1024 * 1024 });

      pick({ target: { files: [avi], value: 'film.avi' } } as unknown as Event);

      expect(component.fileError()).toBe('');
      expect(component.file?.name).toBe('film.avi');
    });

    it('avertit sans bloquer pour une vidéo à convertir de plus de 200 Mo', () => {
      create();
      const mov = new File(['x'], 'film.mov', { type: 'video/quicktime' });
      Object.defineProperty(mov, 'size', { value: 250 * 1024 * 1024 });

      pick({ target: { files: [mov], value: 'film.mov' } } as unknown as Event);
      fixture.detectChanges();

      const root = fixture.nativeElement as HTMLElement;
      expect(component.fileError()).toBe('');
      expect(component.file?.name).toBe('film.mov');
      expect(root.querySelector('#panel-upload .message.warning')?.textContent).toContain(
        "Conversion d'un gros fichier (250.0 Mo, 200 Mo recommandés au plus)",
      );
      // L'envoi part quand même.
      expect(component.upload).toHaveBeenCalled();

      // Un autre choix efface l'avertissement.
      const small = new File(['x'], 'clip.mkv', { type: 'video/x-matroska' });
      pick({ target: { files: [small], value: 'clip.mkv' } } as unknown as Event);
      fixture.detectChanges();
      expect(component.fileWarning()).toBe('');
      expect(root.querySelector('#panel-upload .message.warning')).toBeNull();
    });

    it("n'avertit pas pour un gros fichier qui n'a pas besoin de conversion", () => {
      create();
      const mp4 = new File(['x'], 'clip.mp4', { type: 'video/mp4' });
      Object.defineProperty(mp4, 'size', { value: 20 * 1024 * 1024 });

      pick({ target: { files: [mp4], value: 'clip.mp4' } } as unknown as Event);

      expect(component.fileWarning()).toBe('');
    });

    it('refuse une vidéo dans un format inconnu', () => {
      create();
      const input = { files: [new File(['x'], 'film.wmv', { type: 'video/x-ms-wmv' })], value: 'film.wmv' };

      pick({ target: input } as unknown as Event);

      expect(component.file).toBeUndefined();
      expect(component.fileError()).toContain('Format non supporté');
    });

    describe('envoi d’un dossier entier', () => {
      const inFolder = (relativePath: string, type: string, size = 1000) => {
        const file = new File(['x'], relativePath.split('/').pop()!, { type });
        Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
        Object.defineProperty(file, 'size', { value: size });
        return file;
      };
      /** Choisit le dossier : l'envoi part aussitôt ; renvoie sa fin. */
      const chooseFolder = (files: File[]) => {
        const done = component.chooseUploadFolder({ target: { files } } as unknown as Event);
        fixture.detectChanges();
        return done;
      };
      const postRequest = () => http.expectOne((req) => req.method === 'POST' && req.url === '/api/media');

      it('pendant l’envoi : avertissement sur le stockage gratuit partagé, fichiers ignorés listés', async () => {
        create();
        const pending = chooseFolder([
          inFolder('Musique/a.mp3', 'audio/mpeg', 3 * 1024 * 1024),
          inFolder('Musique/b.mp3', 'audio/mpeg', 2 * 1024 * 1024),
          inFolder('Musique/notes.wma', 'audio/x-ms-wma'),
        ]);

        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('Dossier « Musique » : 2 fichier(s), 5.0 Mo.');
        expect(text).toContain('stockage gratuit partagé par tous les salons (10 Go)');
        expect(text).toContain('Ignorés (format non accepté) : notes.wma');
        for (const name of ['a.mp3', 'b.mp3']) (await vi.waitFor(() => postRequest())).flush(track(name));
        await pending;
      });

      it('dossier sans aucun média : le dit au lieu d’afficher « 0 fichier(s) », rien n’est envoyé', async () => {
        create();
        await chooseFolder([inFolder('Photos/a.png', 'image/png'), inFolder('Photos/b.txt', 'text/plain')]);
        fixture.detectChanges();

        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('Ce dossier ne contient aucun fichier audio ou vidéo.');
        expect(text).not.toContain('0 fichier(s)');
        expect(component.folderPlan()).toBeNull();
        http.expectNone((req) => req.method === 'POST');
      });

      it('dossier de médias que le serveur refuse : liste les fichiers, rien n’est envoyé', async () => {
        create();
        await chooseFolder([inFolder('Sons/a.flac', 'audio/flac'), inFolder('Sons/b.wma', 'audio/x-ms-wma')]);
        fixture.detectChanges();

        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('Aucun fichier de ce dossier ne peut être envoyé');
        expect(text).toContain('a.flac, b.wma');
        expect(text).not.toContain('0 fichier(s)');
        http.expectNone((req) => req.method === 'POST');
      });

      it('envoie les fichiers un par un avec le nom du dossier', async () => {
        create();
        // Choisir le dossier suffit : pas de bouton « Envoyer le dossier ».
        const pending = chooseFolder([inFolder('Musique/a.mp3', 'audio/mpeg'), inFolder('Musique/b.mp3', 'audio/mpeg')]);
        for (const name of ['a.mp3', 'b.mp3']) {
          const request = await vi.waitFor(() => postRequest());
          const body = request.request.body as FormData;
          expect((body.get('file') as File).name).toBe(name);
          expect(body.get('folder')).toBe('Musique');
          expect(body.get('title')).toBe(name);
          request.flush({ ...track(name), folder: 'Musique' });
        }
        await pending;
        fixture.detectChanges();

        expect((fixture.nativeElement as HTMLElement).textContent).toContain(
          'Dossier « Musique » : 2 fichier(s) ajouté(s) au salon.',
        );
        expect(component.busy()).toBe(false);
      });

      it('stockage plein (507) : l’envoi s’arrête et explique pourquoi', async () => {
        create();
        const pending = chooseFolder([
          inFolder('Musique/a.mp3', 'audio/mpeg'),
          inFolder('Musique/b.mp3', 'audio/mpeg'),
          inFolder('Musique/c.mp3', 'audio/mpeg'),
        ]);
        (await vi.waitFor(() => postRequest())).flush(track('a.mp3'));
        (await vi.waitFor(() => postRequest())).flush(
          { message: 'Espace de stockage gratuit épuisé : supprimez des médias du salon ou réessayez plus tard.' },
          { status: 507, statusText: 'Insufficient Storage' },
        );
        await pending;
        fixture.detectChanges();

        http.expectNone((req) => req.method === 'POST');
        expect((fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')?.textContent).toContain(
          'Envoi du dossier arrêté après 1 fichier(s) : Espace de stockage gratuit épuisé',
        );
        expect(component.title.enabled).toBe(true);
      });
    });

    it('formate les tailles pour l’affichage', () => {
      create();

      expect(component.formatSize(512)).toBe('512 o');
      expect(component.formatSize(2048)).toBe('2.0 Ko');
      expect(component.formatSize(3 * 1024 * 1024)).toBe('3.0 Mo');
      expect(component.formatSize(5 * 1024 ** 4)).toBe('5120.0 Go');
    });
  });
});
