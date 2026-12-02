import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Media } from '../../shared/models/media.model';
import { PlaybackState } from '../../shared/models/playback-state.model';
import { SYNC_SOCKET_FACTORY, SyncService } from '../../shared/services/sync.service';
import { FakeSyncSocket } from '../../shared/testing/fake-sync-socket';
import { LocalFilesService } from '../../shared/services/local-files.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { P2pService } from '../../shared/p2p/p2p.service';
import { P2pError } from '../../shared/p2p/p2p-transfer';
import { SyncPlayerComponent } from './sync-player';

const NOW = 1_000_000;
const SAM = { id: 'p2', name: 'Sam' };

const media = (id = 'm1', kind: Media['kind'] = 'audio'): Media => ({
  id,
  source: 'upload',
  duration: null,
  folder: null,
  owner: null,
  kind,
  title: `Média ${id}`,
  originalName: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 2048,
  createdAt: '2026-11-15T10:00:00.000Z',
});

const playback = (overrides: Partial<PlaybackState> = {}): PlaybackState => ({
  mediaId: 'm1',
  paused: true,
  position: 0,
  rate: 1,
  updatedAt: NOW,
  version: 1,
  ...overrides,
});

/** État simulé d'un élément <audio>/<video> (jsdom ne lit aucun média). */
interface FakeMediaState {
  readyState: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  currentTime: number;
  playbackRate: number;
  volume: number;
  muted: boolean;
  networkState: number;
  /** Fin de la plage chargée qui commence à 0 (`buffered`). */
  bufferedEnd: number;
}

describe('SyncPlayerComponent', () => {
  let fixture: ComponentFixture<SyncPlayerComponent>;
  let component: SyncPlayerComponent;
  let http: HttpTestingController;
  let socket: FakeSyncSocket;
  let element: HTMLMediaElement;
  let fake: FakeMediaState;
  let play: ReturnType<typeof vi.fn>;
  let pause: ReturnType<typeof vi.fn>;
  let version: number;

  const host = () => fixture.nativeElement as HTMLElement;
  /** Comme une commande Media Chrome : elle ne touche pas au lecteur, elle émet une demande. */
  const mediaRequest = (selector: string, type: string, detail?: number) => {
    host()
      .querySelector(selector)!
      .dispatchEvent(new CustomEvent(type, { bubbles: true, composed: true, detail }));
    fixture.detectChanges();
  };
  const commands = () => socket.sent('playback:command').map((args) => args[0]);
  const bufferEvents = () =>
    socket.emitted.map((message) => message.event).filter((event) => event.startsWith('buffer:'));

  /** Le serveur diffuse un nouvel état du salon. */
  const receive = (state: PlaybackState | null, waitingFor: { id: string; name: string }[] = []) => {
    version += 1;
    socket.receive('playback:state', {
      version,
      playback: state ? { ...state, version } : null,
      waitingFor,
      action: 'play',
      by: SAM,
    });
    fixture.detectChanges();
  };

  /** Remplace les propriétés du lecteur que jsdom n'implémente pas. */
  const stubElement = (overrides: Partial<FakeMediaState> = {}) => {
    element = host().querySelector('audio, video') as HTMLMediaElement;
    fake = {
      readyState: 4,
      duration: 200,
      paused: true,
      ended: false,
      currentTime: 0,
      playbackRate: 1,
      volume: 1,
      muted: false,
      networkState: 2,
      bufferedEnd: 200,
      ...overrides,
    };
    for (const key of Object.keys(fake) as (keyof FakeMediaState)[]) {
      Object.defineProperty(element, key, {
        configurable: true,
        get: () => fake[key],
        set: (value: never) => (fake[key] = value),
      });
    }
    Object.defineProperty(element, 'buffered', {
      configurable: true,
      get: () => ({ length: 1, start: () => 0, end: () => fake.bufferedEnd }),
    });
    // Comme un vrai navigateur : play() et pause() déclenchent les événements
    // play / pause quand l'état change.
    play = vi.fn(() => {
      const wasPaused = fake.paused;
      fake.paused = false;
      if (wasPaused) element.dispatchEvent(new Event('play'));
      return Promise.resolve();
    });
    pause = vi.fn(() => {
      const wasPlaying = !fake.paused;
      fake.paused = true;
      if (wasPlaying) element.dispatchEvent(new Event('pause'));
    });
    element.play = play as unknown as HTMLMediaElement['play'];
    element.pause = pause as unknown as HTMLMediaElement['pause'];
  };

  /**
   * Met le composant en ligne, charge le média `m1` dans le salon, répond à la
   * demande d'URL, puis simule un lecteur prêt (métadonnées chargées).
   */
  const loadMedia = (state = playback(), overrides: Partial<FakeMediaState> = {}, item = media()) => {
    receive(state);
    http.expectOne(`/api/media/${item.id}/url`).flush({
      url: `/api/media/${item.id}/stream?token=t`,
      expiresAt: '2026-11-15T20:00:00.000Z',
      media: item,
    });
    fixture.detectChanges();
    stubElement(overrides);
    element.dispatchEvent(new Event('loadedmetadata'));
    fixture.detectChanges();
  };

  /** Avance l'horloge : les ticks du lecteur (250 ms) se déclenchent. */
  const advance = (ms: number) => {
    vi.advanceTimersByTime(ms);
    fixture.detectChanges();
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    version = 0;
    socket = new FakeSyncSocket();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: SYNC_SOCKET_FACTORY, useValue: () => socket },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(SyncService).connect('jeton');
    socket.receive('room:state', { version: 0, playback: null, waitingFor: [], participants: [], serverTime: NOW });

    fixture = TestBed.createComponent(SyncPlayerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    http.verify();
    vi.useRealTimers();
  });

  describe('actions venues d’ailleurs que nos contrôles (touche multimédia, casque, menu du navigateur)', () => {
    /**
     * Action de l'utilisateur hors de nos contrôles : le navigateur change
     * l'élément et ne signale que l'événement.
     */
    const user = (event: 'play' | 'pause' | 'seeked', position?: number) => {
      if (event === 'play') fake.paused = false;
      if (event === 'pause') fake.paused = true;
      if (position !== undefined) fake.currentTime = position;
      element.dispatchEvent(new Event(event));
      fixture.detectChanges();
    };
    const typed = () => commands() as { type: string; position?: number }[];
    const sent = (type: string) => typed().filter((command) => command.type === type);

    it('le cadre garde sa taille quelles que soient les proportions de la vidéo', () => {
      receive(playback());
      http.expectOne('/api/media/m1/url').flush({ url: '/u', expiresAt: '', media: media('m1', 'video') });
      fixture.detectChanges();
      stubElement();
      Object.defineProperty(element, 'videoWidth', { configurable: true, value: 1920 });
      Object.defineProperty(element, 'videoHeight', { configurable: true, value: 800 });
      element.dispatchEvent(new Event('loadedmetadata'));
      fixture.detectChanges();

      const stage = host().querySelector<HTMLElement>('.stage')!;
      expect(stage.classList.contains('video')).toBe(true); // cadre 16:9 (voir sync-player.css)
      expect(stage.getAttribute('style') ?? '').not.toContain('ratio');
    });

    it('commandes Media Chrome : elles affichent l’état du salon (position, durée, pause, volume)', () => {
      loadMedia(playback({ paused: true, position: 30 }), { currentTime: 30 }, media('m1', 'video'));
      const attr = (selector: string, name: string) => host().querySelector(selector)?.getAttribute(name);

      expect(attr('media-time-range', 'mediacurrenttime')).toBe('30');
      expect(attr('media-time-range', 'mediaduration')).toBe('200');
      expect(attr('media-play-button', 'mediapaused')).toBe('');
      expect(attr('media-seek-forward-button', 'seekoffset')).toBe('10');
      expect(attr('media-seek-backward-button', 'mediacurrenttime')).toBe('30');
      expect(attr('media-time-display', 'mediaduration')).toBe('200');
      expect(attr('media-mute-button', 'mediavolumelevel')).toBe('high');
      expect(attr('media-fullscreen-button', 'mediaisfullscreen')).toBeNull();

      receive(playback({ paused: false, position: 30, updatedAt: NOW }));
      expect(attr('media-play-button', 'mediapaused')).toBeNull();
    });

    it('un seul jeu de contrôles, le nôtre : pas de contrôles natifs, pour la vidéo comme pour l’audio', () => {
      loadMedia(playback(), {}, media('m1', 'video'));
      expect(host().querySelector('video')?.hasAttribute('controls')).toBe(false);
      expect(host().querySelector('.stage .controls .main')).not.toBeNull();

      receive(playback({ mediaId: 'm2' }));
      http.expectOne('/api/media/m2/url').flush({ url: '/u2', expiresAt: '', media: media('m2', 'audio') });
      fixture.detectChanges();
      expect(host().querySelector('audio')?.hasAttribute('controls')).toBe(false);
      expect(host().querySelector('.stage .controls .main')).not.toBeNull();
    });

    it('lecture native, salon en pause : tout le salon lit, sans que le lecteur soit remis en pause', () => {
      loadMedia(playback({ paused: true, position: 30 }), { currentTime: 30 });

      user('play');
      advance(300);

      expect(typed()).toEqual([{ type: 'play' }]);
      advance(600);
      expect(pause).not.toHaveBeenCalled();
    });

    it('pause native, salon en lecture : tout le salon s’arrête, sans relance entre-temps', () => {
      loadMedia(playback({ paused: false, position: 30 }), { currentTime: 30 });
      play.mockClear();

      user('pause');
      advance(300);

      expect(typed()).toEqual([{ type: 'pause' }]);
      advance(600);
      expect(play).not.toHaveBeenCalled();
    });

    it('le salon répond : la surveillance reprend aussitôt la main', () => {
      loadMedia(playback({ paused: false, position: 30 }), { currentTime: 30 });
      user('pause');
      advance(300);

      receive(playback({ paused: true, position: 30.3, updatedAt: NOW + 300 }));

      expect(fake.paused).toBe(true);
      expect(typed()).toEqual([{ type: 'pause' }]);
    });

    it('saut natif : tout le salon se déplace, une seule fois pendant le glissement', () => {
      loadMedia(playback({ paused: false, position: 10 }), { currentTime: 10 });

      user('seeked', 60);
      advance(100);
      user('seeked', 95);
      advance(300);

      expect(typed()).toEqual([{ type: 'seek', position: 95 }]);
      // Aucune correction de dérive ne l'a ramené en arrière entre-temps.
      expect(fake.currentTime).toBe(95);
    });

    it('Firefox pendant le glissement (pause, saut, relance) : seulement le saut part au salon', () => {
      loadMedia(playback({ paused: false, position: 10 }), { currentTime: 10 });

      user('pause');
      user('seeked', 70);
      user('play');
      advance(300);

      expect(typed()).toEqual([{ type: 'seek', position: 70 }]);
    });

    it('les changements faits par le lecteur lui-même ne repartent jamais comme commandes', () => {
      // Le salon lit : le lecteur se lance lui-même (événement play compris).
      loadMedia(playback({ paused: false, position: 10 }), { currentTime: 10 });
      // Dérive de 3 s : le lecteur saute lui-même à la bonne position.
      fake.currentTime = 7;
      advance(1000);
      expect(fake.currentTime).toBeCloseTo(11, 0);
      element.dispatchEvent(new Event('seeked'));
      // Le salon passe en pause : le lecteur s'arrête lui-même (événement pause compris).
      receive(playback({ paused: true, position: 11, updatedAt: NOW + 1000 }));
      advance(1000);

      expect(commands()).toEqual([]);
    });

    it('touche multimédia ou casque (pause sans clic sur la page) : c’est aussi l’utilisateur', () => {
      loadMedia(playback({ paused: false, position: 10 }), { currentTime: 10 });

      user('pause');
      advance(300);

      expect(sent('pause')).toEqual([{ type: 'pause' }]);
    });

    it('la pause automatique en fin de média n’est pas une pause du salon', () => {
      loadMedia(playback({ paused: false, position: 199 }), { currentTime: 200, duration: 200 });

      fake.ended = true;
      user('pause');
      advance(300);

      expect(sent('pause')).toEqual([]);
      expect(sent('seek')).toEqual([]);
    });

    it('lecture native quand le navigateur bloquait la lecture automatique : vaut le clic demandé', async () => {
      loadMedia(playback({ paused: true }));
      play.mockImplementation(() => Promise.reject(new DOMException('bloqué', 'NotAllowedError')));
      receive(playback({ paused: false, position: 0, updatedAt: NOW }));
      await vi.advanceTimersByTimeAsync(0);
      expect(component.needsGesture()).toBe(true);

      play.mockImplementation(() => {
        fake.paused = false;
        return Promise.resolve();
      });
      user('play');
      advance(300);

      expect(component.needsGesture()).toBe(false);
      expect(sent('play')).toEqual([]); // le salon lisait déjà
    });

    it('volume et sourdine changés avec les contrôles natifs : reflétés dans nos réglages', () => {
      loadMedia();

      fake.volume = 0.3;
      fake.muted = true;
      element.dispatchEvent(new Event('volumechange'));
      fixture.detectChanges();

      expect(component.volume()).toBe(0.3);
      expect(host().querySelector('media-mute-button')?.getAttribute('mediavolumelevel')).toBe('off');
      expect(commands()).toEqual([]);
    });
  });

  describe('plein écran : contrôles et discussion dans le cadre', () => {
    const chat = (id: string, from: { id: string; name: string }, text: string) =>
      socket.receive('chat:message', { id, from, text, at: NOW });
    let fullscreenElement: Element | null = null;
    const stage = () => host().querySelector<HTMLElement>('.stage')!;
    const toasts = () => Array.from(host().querySelectorAll('.chat-toast')).map((li) => li.textContent?.trim());
    const enterFullscreen = (element: Element | null = stage()) => {
      fullscreenElement = element;
      document.dispatchEvent(new Event('fullscreenchange'));
      fixture.detectChanges();
    };

    beforeEach(() => {
      fullscreenElement = null;
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreenElement });
      TestBed.inject(RoomSessionService).open({
        room: { code: 'K7P2QX', participants: [], expiresAt: '2026-11-26T10:00:00.000Z' },
        participant: { id: 'moi', name: 'Moi' },
        token: 'jeton',
      });
      loadMedia(playback(), {}, media('m1', 'video'));
    });
    afterEach(() => {
      delete (document as unknown as Record<string, unknown>)['fullscreenElement'];
    });

    it('le bouton Plein écran met le cadre (vidéo + messages) en plein écran, pas la vidéo seule', () => {
      const request = vi.fn(() => Promise.resolve());
      stage().requestFullscreen = request;

      mediaRequest('media-fullscreen-button', 'mediaenterfullscreenrequest');

      expect(request).toHaveBeenCalled();
    });

    const chatButton = () =>
      Array.from(host().querySelectorAll<HTMLButtonElement>('.controls button')).find(
        (button) => button.textContent?.trim() === 'Discussion',
      );
    const hideChat = () => {
      chatButton()!.click();
      fixture.detectChanges();
    };

    it('en plein écran, la discussion est à droite de la vidéo, avec sa saisie ; le bouton la masque', () => {
      expect(host().querySelector('app-chat')).toBeNull();
      expect(chatButton()).toBeUndefined();

      enterFullscreen();
      const panel = stage().querySelector('app-chat.in-stage');
      expect(panel).not.toBeNull();
      expect(panel!.querySelector('input')).not.toBeNull();
      // Discussion affichée : pas de bulle par-dessus la vidéo.
      chat('c1', SAM, 'Salut');
      fixture.detectChanges();
      expect(toasts()).toEqual([]);
      expect(panel!.textContent).toContain('Salut');

      hideChat();
      expect(chatButton()!.getAttribute('aria-pressed')).toBe('false');
      expect(stage().querySelector('app-chat')).toBeNull();
    });

    it('le bouton du plein écran indique le plein écran et en sort', () => {
      const exit = vi.fn(() => Promise.resolve());
      document.exitFullscreen = exit;
      enterFullscreen();

      expect(host().querySelector('media-fullscreen-button')?.getAttribute('mediaisfullscreen')).toBe('');
      mediaRequest('media-fullscreen-button', 'mediaexitfullscreenrequest');

      expect(exit).toHaveBeenCalled();
    });

    it('en lecture, les contrôles se cachent après 3 s sans mouvement, et reviennent au mouvement', () => {
      receive(playback({ paused: false, position: 0, updatedAt: NOW }));
      enterFullscreen();
      expect(stage().classList.contains('idle')).toBe(false);

      advance(3000);
      expect(stage().classList.contains('idle')).toBe(true);

      stage().dispatchEvent(new MouseEvent('mousemove'));
      fixture.detectChanges();
      expect(stage().classList.contains('idle')).toBe(false);

      // En pause, ils restent affichés.
      receive(playback({ paused: true, position: 3 }));
      advance(5000);
      expect(stage().classList.contains('idle')).toBe(false);
    });

    it('un message d’un autre apparaît par-dessus la vidéo quand la discussion est masquée, puis disparaît', () => {
      enterFullscreen();
      hideChat();

      chat('c1', SAM, 'Regarde cette scène !');
      fixture.detectChanges();
      expect(toasts()).toEqual(['Sam Regarde cette scène !']);
      expect(getComputedStyle(host().querySelector('.chat-overlay')!).pointerEvents).toBe('none');

      advance(6000);
      expect(toasts()).toEqual([]);
    });

    it('hors plein écran, ses propres messages et l’historique : rien par-dessus la vidéo', () => {
      chat('c1', SAM, 'avant le plein écran');
      enterFullscreen();
      chat('c2', { id: 'moi', name: 'Moi' }, 'mon message');
      fixture.detectChanges();

      expect(toasts()).toEqual([]);

      enterFullscreen(null); // sortie du plein écran
      chat('c3', SAM, 'après');
      fixture.detectChanges();
      expect(host().querySelector('.chat-overlay')).toBeNull();
    });

    it('trois messages au plus à la fois', () => {
      enterFullscreen();
      hideChat();

      for (const n of [1, 2, 3, 4]) chat(`c${n}`, SAM, `message ${n}`);
      fixture.detectChanges();

      expect(toasts()).toEqual(['Sam message 2', 'Sam message 3', 'Sam message 4']);
    });

    it('vidéo seule en plein écran (bouton natif de Firefox) : tente le cadre sans quitter le plein écran', async () => {
      const exit = vi.fn(() => Promise.resolve());
      const request = vi.fn(() => Promise.reject(new TypeError('refusé hors geste')));
      document.exitFullscreen = exit;
      stage().requestFullscreen = request;

      enterFullscreen(host().querySelector('video'));
      await vi.advanceTimersByTimeAsync(0);

      expect(request).toHaveBeenCalled();
      // Refusé : la vidéo reste en plein écran, on n'en sort surtout pas.
      expect(exit).not.toHaveBeenCalled();
    });

    it('double-clic sur la vidéo : plein écran du cadre, puis sortie', () => {
      const request = vi.fn(() => Promise.resolve());
      const exit = vi.fn(() => Promise.resolve());
      stage().requestFullscreen = request;
      document.exitFullscreen = exit;
      const video = host().querySelector('video')!;

      // Les contrôles natifs ne doivent pas recevoir le double-clic (Firefox mettrait la vidéo seule en plein écran).
      const reachedVideo = vi.fn();
      video.addEventListener('dblclick', reachedVideo);
      const first = new MouseEvent('dblclick', { cancelable: true, bubbles: true });
      video.dispatchEvent(first);
      expect(first.defaultPrevented).toBe(true);
      expect(reachedVideo).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalled();

      enterFullscreen();
      video.dispatchEvent(new MouseEvent('dblclick', { cancelable: true, bubbles: true }));
      expect(exit).toHaveBeenCalled();

      // Un double-clic ailleurs dans la page n'est pas touché.
      const elsewhere = new MouseEvent('dblclick', { cancelable: true, bubbles: true });
      host().querySelector('h2')!.dispatchEvent(elsewhere);
      expect(elsewhere.defaultPrevented).toBe(false);
    });

    it('vidéo seule en plein écran (Firefox) : le message devient un sous-titre en haut à droite, retiré après 6 s', () => {
      const cues: { text: string; line: number; align: string }[] = [];
      const track = { mode: 'disabled', addCue: vi.fn((cue) => cues.push(cue)), removeCue: vi.fn() };
      const video = host().querySelector('video')!;
      (video as unknown as { addTextTrack: unknown }).addTextTrack = vi.fn(() => track);
      class FakeCue {
        line = -1;
        position = 0;
        align = '';
        constructor(public startTime: number, public endTime: number, public text: string) {}
      }
      vi.stubGlobal('VTTCue', FakeCue);
      stage().requestFullscreen = vi.fn(() => Promise.reject(new TypeError('refusé hors geste')));
      enterFullscreen(video);

      chat('c1', SAM, 'Regarde !');

      expect(track.mode).toBe('showing');
      expect(cues.map(({ text, line, align }) => ({ text, line, align }))).toEqual([
        { text: 'Sam : Regarde !', line: 0, align: 'end' },
      ]);
      advance(6000);
      expect(track.removeCue).toHaveBeenCalledWith(cues[0]);
      vi.unstubAllGlobals();
    });

    it('pas de controlslist="nofullscreen" : il désactive le clic sur l’image dans Chrome', () => {
      expect(host().querySelector('video')?.hasAttribute('controlslist')).toBe(false);
    });
  });

  describe('partage direct (P2P)', () => {
    const p2pMedia = (ownerId = 'alex'): Media => ({
      ...media('p1', 'video'),
      source: 'p2p',
      duration: 8,
      owner: { id: ownerId, name: 'Alex' },
      title: 'Film en direct',
    });
    let p2p: P2pService;
    let prepare: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      p2p = TestBed.inject(P2pService);
      prepare = vi.spyOn(p2p, 'prepare');
      vi.spyOn(p2p, 'forget');
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mon-fichier');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
      TestBed.inject(RoomSessionService).open({
        room: { code: 'K7P2QX', participants: [], expiresAt: '2026-11-25T20:00:00.000Z' },
        participant: { id: 'sam', name: 'Sam' },
        token: 'jeton',
      });
    });
    afterEach(() => vi.restoreAllMocks());

    const loadP2p = async (item = p2pMedia()) => {
      receive(playback({ mediaId: 'p1' }));
      http.expectOne('/api/media/p1/url').flush({ url: null, expiresAt: null, media: item });
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
    };

    it('spectateur : se connecte à celui qui partage, puis lit le flux servi par le service worker', async () => {
      let resolve!: (url: string) => void;
      prepare.mockReturnValue(new Promise((r) => (resolve = r)));

      await loadP2p();
      expect(host().textContent).toContain('Connexion directe à Alex…');
      expect(host().querySelector('video')).toBeNull();

      resolve('/p2p-stream/p1?page=abc');
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();

      expect(host().querySelector('video')?.getAttribute('src')).toBe('/p2p-stream/p1?page=abc');
      expect(host().textContent).not.toContain('Connexion directe à Alex…');
    });

    it.each([
      ['offline', 'Alex n’est pas connecté', false],
      ['failed', 'Connexion directe impossible avec Alex', true],
      ['not-shared', 'Alex ne partage plus ce fichier', true],
      ['closed', 'Le transfert depuis Alex s’est interrompu', true],
    ] as const)('échec « %s » : explication claire et bouton Réessayer', async (code, message, forgets) => {
      prepare.mockRejectedValue(new P2pError(code));

      await loadP2p();

      const alert = host().querySelector('[role="alert"]');
      expect(alert?.textContent).toContain(message);
      expect(alert?.querySelector('button')?.textContent).toContain('Réessayer');
      expect(vi.mocked(p2p.forget).mock.calls.length > 0).toBe(forgets);
    });

    it('celui qui partage lit son propre fichier, sans connexion', async () => {
      const file = new File(['x'], 'film.mp4');
      p2p.share('p1', file);

      await loadP2p(p2pMedia('sam'));

      expect(prepare).not.toHaveBeenCalled();
      expect(host().querySelector('video')?.getAttribute('src')).toBe('blob:mon-fichier');
    });

    it('celui qui partage a rechargé la page : il rechoisit son fichier (même durée) et le partage de nouveau', async () => {
      const probe = vi.spyOn(TestBed.inject(LocalFilesService), 'probe').mockResolvedValue({ duration: 8.3, kind: 'video' });

      await loadP2p(p2pMedia('sam'));
      expect(host().querySelector('.local-pick')?.textContent).toContain('choisissez de nouveau ce fichier');

      const file = new File(['x'], 'film.mp4');
      await component.chooseLocalFile({ target: { files: [file], value: 'x' } } as unknown as Event);
      fixture.detectChanges();

      expect(probe).toHaveBeenCalled();
      expect(p2p.sharedFile('p1')).toBe(file);
      expect(host().querySelector('video')?.getAttribute('src')).toBe('blob:mon-fichier');
    });

    it('blocage pendant la lecture : affiche le débit reçu et celui que demande la vidéo', async () => {
      prepare.mockResolvedValue('/p2p-stream/p1?page=abc');
      const speed = vi.spyOn(p2p, 'speed').mockReturnValue({ received: 1.2, needed: 2.4 });
      await loadP2p();
      stubElement();
      element.dispatchEvent(new Event('loadedmetadata'));
      receive(playback({ mediaId: 'p1', paused: false, position: 0, updatedAt: Date.now() }));

      fake.readyState = 2;
      advance(1250); // blocage signalé, puis un tick de plus

      expect(bufferEvents()).toEqual(['buffer:start']);
      expect(speed).toHaveBeenCalledWith('p1', 8);
      expect(host().querySelector('.p2p-speed')?.textContent).toContain(
        'Reçu depuis Alex : 1.2 Mbit/s, la vidéo en demande 2.4 : le débit montant de Alex est trop faible',
      );

      // Assez d'avance : le message disparaît avec la fin du blocage.
      fake.readyState = 4;
      advance(250);
      expect(host().querySelector('.p2p-speed')).toBeNull();
    });

    it('flux interrompu pendant la lecture : explication, la connexion est oubliée', async () => {
      prepare.mockResolvedValue('/p2p-stream/p1?page=abc');
      await loadP2p();

      host().querySelector('video')!.dispatchEvent(new Event('error'));
      fixture.detectChanges();

      expect(host().querySelector('[role="alert"]')?.textContent).toContain('Le transfert depuis Alex s’est interrompu');
      expect(p2p.forget).toHaveBeenCalledWith('alex');
    });

    describe('dossier partagé en direct, côté celui qui partage', () => {
      const inFolder = (path: string): Media => ({
        ...p2pMedia('sam'),
        id: `p-${path}`,
        folder: 'Ma série',
        originalName: path,
        title: path,
      });
      const folderFile = (relativePath: string) => {
        const file = new File(['x'], relativePath.split('/').pop()!, { type: 'video/mp4' });
        Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
        return file;
      };
      let localFiles: LocalFilesService;

      beforeEach(() => {
        localFiles = TestBed.inject(LocalFilesService);
        vi.spyOn(localFiles, 'fromFolder').mockImplementation(async (media) => ({
          status: 'found',
          chosen: { file: new File(['x'], media.originalName), info: { duration: 8, kind: 'video' } },
        }));
      });

      it('dossier déjà choisi pendant la session : le fichier joué est repris et partagé, sans rien demander', async () => {
        localFiles.rememberFolder('Ma série', [{ path: 'ep02.mp4', file: new File(['x'], 'ep02.mp4') }]);
        receive(playback({ mediaId: 'p-ep02.mp4' }));
        http.expectOne('/api/media/p-ep02.mp4/url').flush({ url: null, expiresAt: null, media: inFolder('ep02.mp4') });
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(0);
        fixture.detectChanges();

        expect(p2p.sharedFile('p-ep02.mp4')?.name).toBe('ep02.mp4');
        expect(host().querySelector('video')?.getAttribute('src')).toBe('blob:mon-fichier');
        expect(host().querySelector('.local-pick')).toBeNull();
      });

      it('page rechargée : rechoisir le dossier repartage tous ses fichiers, pas seulement celui joué', async () => {
        receive(playback({ mediaId: 'p-ep02.mp4' }));
        http.expectOne('/api/media/p-ep02.mp4/url').flush({ url: null, expiresAt: null, media: inFolder('ep02.mp4') });
        fixture.detectChanges();
        expect(host().querySelector('.local-pick input[webkitdirectory]')).not.toBeNull();

        const pending = component.chooseLocalFolder({
          target: { files: [folderFile('Ma série/ep01.mp4'), folderFile('Ma série/ep02.mp4')], value: 'x' },
        } as unknown as Event);
        (await vi.waitFor(() => http.expectOne((req) => req.url === '/api/media/folder'))).flush([
          inFolder('ep01.mp4'),
          inFolder('ep02.mp4'),
          { ...inFolder('autre.mp4'), owner: { id: 'alex', name: 'Alex' } }, // pas à moi
        ]);
        await pending;
        fixture.detectChanges();

        expect(p2p.sharedFile('p-ep01.mp4')?.name).toBe('ep01.mp4');
        expect(p2p.sharedFile('p-ep02.mp4')?.name).toBe('ep02.mp4');
        expect(p2p.sharedFile('p-autre.mp4')).toBeUndefined();
        expect(host().querySelector('video')?.getAttribute('src')).toBe('blob:mon-fichier');
      });
    });

    describe('qualité adaptée (diffusion de ce que joue le lecteur de celui qui partage)', () => {
      const stream = { id: 'flux' } as unknown as MediaStream;
      let watchLive: ReturnType<typeof vi.spyOn>;
      let onLost: () => void;
      const qualityButton = (label: string) =>
        Array.from(host().querySelectorAll<HTMLButtonElement>('.quality button')).find(
          (button) => button.textContent?.trim() === label,
        )!;

      beforeEach(() => {
        localStorage.removeItem('sharing_platform_p2p_quality');
        watchLive = vi.spyOn(p2p, 'watchLive').mockImplementation((_media, lost) => {
          onLost = lost;
          return Promise.resolve(stream);
        });
        vi.spyOn(p2p, 'stopLive');
      });
      afterEach(() => localStorage.removeItem('sharing_platform_p2p_quality'));

      /** Passe en qualité adaptée et simule le chargement de la diffusion. */
      const goLive = async () => {
        prepare.mockResolvedValue('/p2p-stream/p1?page=abc');
        await loadP2p();
        qualityButton('Adaptée').click();
        await vi.advanceTimersByTimeAsync(0);
        fixture.detectChanges();
        stubElement({ duration: Infinity, currentTime: 3 });
        element.dispatchEvent(new Event('loadedmetadata'));
        fixture.detectChanges();
      };

      it('le choix Originale / Adaptée est proposé au spectateur, pas à celui qui partage', async () => {
        prepare.mockResolvedValue('/p2p-stream/p1?page=abc');
        await loadP2p();
        expect(qualityButton('Originale').getAttribute('aria-pressed')).toBe('true');
        expect(qualityButton('Adaptée').getAttribute('aria-pressed')).toBe('false');

        receive(playback({ mediaId: 'm2' }));
        http.expectOne('/api/media/m2/url').flush({ url: null, expiresAt: null, media: { ...p2pMedia('sam'), id: 'm2' } });
        fixture.detectChanges();
        expect(host().querySelector('.quality')).toBeNull();
      });

      it('passer en adaptée : la diffusion remplace le fichier, sans URL, et le choix est retenu', async () => {
        await goLive();

        expect(watchLive).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), expect.any(Function));
        expect(component.liveStream()).toBe(stream);
        expect((element as HTMLMediaElement & { srcObject: unknown }).srcObject).toBe(stream);
        expect(element.hasAttribute('src')).toBe(false);
        expect(localStorage.getItem('sharing_platform_p2p_quality')).toBe('adaptive');
        // La durée reste celle du média (une diffusion n'en a pas).
        expect(component.duration()).toBe(8);
      });

      it('suit le salon par lecture et pause seulement, sans jamais déplacer la diffusion', async () => {
        await goLive();

        receive(playback({ mediaId: 'p1', paused: false, position: 5, updatedAt: Date.now() }));
        expect(play).toHaveBeenCalled();
        advance(2000);
        expect(fake.currentTime).toBe(3); // aucun saut ni changement de vitesse
        expect(fake.playbackRate).toBe(1);
        expect(component.position()).toBeCloseTo(7, 0); // position affichée : celle du salon

        receive(playback({ mediaId: 'p1', paused: true, position: 6 }));
        expect(pause).toHaveBeenCalled();
        expect(fake.currentTime).toBe(3);
        expect(component.position()).toBe(6);
      });

      it('pause depuis les contrôles natifs : commande pour tout le salon ; un « saut » natif est ignoré', async () => {
        await goLive();
        receive(playback({ mediaId: 'p1', paused: false, position: 5, updatedAt: Date.now() }));
        advance(1000);

        fake.paused = true;
        element.dispatchEvent(new Event('pause'));
        element.dispatchEvent(new Event('seeked'));
        advance(1000);

        expect(commands().map((command) => (command as { type: string }).type)).toEqual(['pause']);
      });

      it('lancement automatique : la diffusion reçue, le spectateur se dit prêt (même sans image encore)', async () => {
        prepare.mockResolvedValue('/p2p-stream/p1?page=abc');
        await loadP2p();
        qualityButton('Adaptée').click();
        await vi.advanceTimersByTimeAsync(0);
        fixture.detectChanges();
        // La source est en pause pendant l'attente : pas encore d'image ni de métadonnées.
        stubElement({ readyState: 0, duration: NaN });

        receive(playback({ mediaId: 'p1', paused: true, position: 0 }), [{ id: 'sam', name: 'Sam' }]);
        advance(500);

        expect(bufferEvents()).toEqual(['buffer:end']);
      });

      it('connexion perdue pendant la lecture : explication et « Réessayer »', async () => {
        await goLive();

        onLost();
        fixture.detectChanges();

        expect(component.liveStream()).toBeNull();
        expect(host().querySelector('[role="alert"]')?.textContent).toContain('Le transfert depuis Alex s’est interrompu');
      });

      it('passer en adaptée pendant que le fichier se prépare : la réponse tardive est ignorée', async () => {
        let resolvePrepare!: (url: string) => void;
        prepare.mockReturnValue(new Promise((resolve) => (resolvePrepare = resolve)));
        await loadP2p();

        qualityButton('Adaptée').click();
        await vi.advanceTimersByTimeAsync(0);
        resolvePrepare('/p2p-stream/p1?page=abc'); // la préparation du fichier finit après coup
        await vi.advanceTimersByTimeAsync(0);
        fixture.detectChanges();

        expect(component.liveStream()).toBe(stream);
        expect(host().querySelector('video')?.hasAttribute('src')).toBe(false);
      });

      it('diffusion impossible : même explication qu’en qualité originale', async () => {
        watchLive.mockRejectedValue(new P2pError('failed'));
        prepare.mockResolvedValue('/p2p-stream/p1?page=abc');
        await loadP2p();
        qualityButton('Adaptée').click();
        await vi.advanceTimersByTimeAsync(0);
        fixture.detectChanges();

        expect(host().querySelector('[role="alert"]')?.textContent).toContain('Connexion directe impossible');
      });

      it('revenir en originale : la diffusion est fermée, le fichier repris, sans pause envoyée au salon', async () => {
        await goLive();
        receive(playback({ mediaId: 'p1', paused: false, position: 5, updatedAt: Date.now() }));
        advance(1000);
        prepare.mockClear();

        qualityButton('Originale').click();
        element.dispatchEvent(new Event('pause')); // l'ancien élément, retiré, se met en pause
        await vi.advanceTimersByTimeAsync(0);
        fixture.detectChanges();
        advance(1000);

        expect(p2p.stopLive).toHaveBeenCalled();
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(component.liveStream()).toBeNull();
        expect(host().querySelector('video')?.getAttribute('src')).toBe('/p2p-stream/p1?page=abc');
        expect(commands()).toEqual([]);
      });

      it('qualité adaptée retenue : la prochaine fois, la diffusion s’ouvre directement', async () => {
        localStorage.setItem('sharing_platform_p2p_quality', 'adaptive');
        fixture.destroy();
        fixture = TestBed.createComponent(SyncPlayerComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
        await loadP2p();

        expect(watchLive).toHaveBeenCalled();
        expect(prepare).not.toHaveBeenCalled();
      });

      it('celui qui partage : son lecteur devient la source de la diffusion', async () => {
        const setLiveSource = vi.spyOn(p2p, 'setLiveSource');
        const file = new File(['x'], 'film.mp4');
        p2p.share('p1', file);
        await loadP2p(p2pMedia('sam'));

        expect(setLiveSource).toHaveBeenCalledWith('p1', expect.any(Function));
        const element = (setLiveSource.mock.calls.at(-1)![1] as () => HTMLMediaElement | null)();
        expect(element).toBe(host().querySelector('video'));
      });
    });
  });

  describe('média local : chacun lit sa propre copie, reconnue à sa durée', () => {
    const local = (): Media => ({
      ...media('loc', 'video'),
      source: 'local',
      duration: 5423.48,
      title: 'Film du soir',
    });
    let probe: ReturnType<typeof vi.spyOn>;
    let localFiles: LocalFilesService;

    beforeEach(() => {
      localFiles = TestBed.inject(LocalFilesService);
      probe = vi.spyOn(localFiles, 'probe');
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:copie-locale');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    /** Le salon charge le média local : l'API ne renvoie pas d'URL. */
    const loadLocal = (state = playback({ mediaId: 'loc' })) => {
      receive(state);
      http.expectOne('/api/media/loc/url').flush({ url: null, expiresAt: null, media: local() });
      fixture.detectChanges();
    };
    const pick = async (name: string) => {
      const input = { files: [new File(['x'], name)], value: name };
      await component.chooseLocalFile({ target: input } as unknown as Event);
      fixture.detectChanges();
      return input;
    };

    it('demande la copie locale au lieu de télécharger, contrôles du salon toujours là', () => {
      loadLocal();

      expect(host().querySelector('audio, video')).toBeNull();
      expect(host().querySelector('.local-pick')?.textContent).toContain('Choisissez votre copie de « Film du soir »');
      expect(host().querySelector('.local-pick')?.textContent).toContain('durée 1:30:23');
      expect(host().querySelector('.controls .main')).not.toBeNull();
      expect(component.duration()).toBe(5423.48);
    });

    it('refuse une copie dont la durée diffère de plus de 1 s', async () => {
      loadLocal();
      probe.mockResolvedValue({ duration: 180, kind: 'audio' });

      const input = await pick('autre.mp3');

      expect(host().querySelector('[role="alert"]')?.textContent).toContain(
        'Ce fichier dure 3:00, celui du salon 1:30:23',
      );
      expect(host().querySelector('audio, video')).toBeNull();
      expect(localFiles.get('loc')).toBeUndefined();
      expect(input.value).toBe('');
    });

    it('refuse un fichier que le navigateur ne sait pas lire', async () => {
      loadLocal();
      probe.mockRejectedValue(new Error('Fichier illisible par ce navigateur'));

      await pick('film.avi');

      expect(host().querySelector('[role="alert"]')?.textContent).toContain('ne sait pas lire ce fichier');
      expect(host().querySelector('audio, video')).toBeNull();
    });

    it('accepte une copie au nom différent et de même durée, puis suit l’état du salon', async () => {
      loadLocal(playback({ mediaId: 'loc', paused: true, position: 42 }));
      probe.mockResolvedValue({ duration: 5424.1, kind: 'video' });

      await pick('Mon film - copie (1080p).mp4');

      const video = host().querySelector('video');
      expect(video?.getAttribute('src')).toBe('blob:copie-locale');
      expect(host().querySelector('.local-pick')).toBeNull();
      expect(localFiles.get('loc')?.file.name).toBe('Mon film - copie (1080p).mp4');

      // Même lecteur et même synchronisation que pour un fichier envoyé.
      stubElement({ duration: 5424.1 });
      element.dispatchEvent(new Event('loadedmetadata'));
      fixture.detectChanges();
      expect(fake.currentTime).toBe(42);
      expect(host().querySelector('media-fullscreen-button')).not.toBeNull();
    });

    it('une copie déjà choisie pendant la session est reprise sans redemander', () => {
      localFiles.remember('loc', { file: new File(['x'], 'film.mp4'), info: { duration: 5423.48, kind: 'video' } });

      loadLocal();

      expect(host().querySelector('video')?.getAttribute('src')).toBe('blob:copie-locale');
      expect(host().querySelector('.local-pick')).toBeNull();
      expect(probe).not.toHaveBeenCalled();
    });

    it('une copie audio d’un média vidéo est lue dans un lecteur audio', async () => {
      loadLocal();
      probe.mockResolvedValue({ duration: 5423.48, kind: 'audio' });

      await pick('bande-son.mp3');

      expect(host().querySelector('audio')?.getAttribute('src')).toBe('blob:copie-locale');
      expect(host().querySelector('video')).toBeNull();
    });

    it('si la copie se révèle illisible : message, et elle est oubliée', async () => {
      loadLocal();
      probe.mockResolvedValue({ duration: 5423.48, kind: 'video' });
      await pick('film.mp4');

      host().querySelector('video')!.dispatchEvent(new Event('error'));
      fixture.detectChanges();

      expect(host().querySelector('[role="alert"]')?.textContent).toContain('ne parvient pas à lire ce fichier local');
      expect(localFiles.get('loc')).toBeUndefined();
    });

    describe('fichier d’un dossier local', () => {
      const inFolderMedia = (): Media => ({
        ...local(),
        folder: 'Ma série',
        originalName: 'Saison 1/ep01.mkv',
        title: 'ep01.mkv',
      });
      const loadFolderMedia = () => {
        receive(playback({ mediaId: 'loc' }));
        http.expectOne('/api/media/loc/url').flush({ url: null, expiresAt: null, media: inFolderMedia() });
        fixture.detectChanges();
      };
      const folderFile = (relativePath: string) => {
        const file = new File(['x'], relativePath.split('/').pop()!, { type: 'video/x-matroska' });
        Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
        return file;
      };
      const pickFolder = async (files: File[]) => {
        await component.chooseLocalFolder({ target: { files, value: 'x' } } as unknown as Event);
        fixture.detectChanges();
      };

      it('demande le dossier de même nom, pas un fichier seul', () => {
        loadFolderMedia();

        const pickBox = host().querySelector('.local-pick')!;
        expect(pickBox.textContent).toContain('Fichier « Saison 1/ep01.mkv » du dossier « Ma série »');
        expect(pickBox.querySelector('input')?.hasAttribute('webkitdirectory')).toBe(true);
      });

      it('refuse un dossier d’un autre nom', async () => {
        loadFolderMedia();

        await pickFolder([folderFile('Autre/Saison 1/ep01.mkv')]);

        expect(host().querySelector('[role="alert"]')?.textContent).toContain(
          'Ce dossier s’appelle « Autre », celui du salon « Ma série »',
        );
        expect(probe).not.toHaveBeenCalled();
      });

      it('dossier de même nom sans ce fichier : le dit', async () => {
        loadFolderMedia();

        await pickFolder([folderFile('Ma série/Saison 1/ep02.mkv')]);

        expect(host().querySelector('[role="alert"]')?.textContent).toContain(
          'Votre dossier « Ma série » ne contient pas « Saison 1/ep01.mkv »',
        );
      });

      it('même chemin mais autre durée : refusé', async () => {
        loadFolderMedia();
        probe.mockResolvedValue({ duration: 60, kind: 'video' });

        await pickFolder([folderFile('Ma série/Saison 1/ep01.mkv')]);

        expect(host().querySelector('[role="alert"]')?.textContent).toContain('Ce fichier dure 1:00');
        expect(host().querySelector('video')).toBeNull();
      });

      it('même nom de dossier, même chemin, même durée : le fichier est lu et synchronisé', async () => {
        loadFolderMedia();
        probe.mockResolvedValue({ duration: 5423.9, kind: 'video' });

        await pickFolder([folderFile('Ma série/Saison 1/ep01.mkv'), folderFile('Ma série/Saison 1/ep02.mkv')]);

        expect(host().querySelector('video')?.getAttribute('src')).toBe('blob:copie-locale');
        expect(host().querySelector('.local-pick')).toBeNull();
      });

      it('dossier déjà relié pendant la session (ou ailleurs dans la page) : lu sans rien redemander', async () => {
        loadFolderMedia();
        probe.mockResolvedValue({ duration: 5423.48, kind: 'video' });

        // La carte « Synchroniser un fichier local » relie le dossier pendant que le lecteur attend.
        localFiles.rememberFolder('Ma série', [{ path: 'Saison 1/ep01.mkv', file: folderFile('Ma série/Saison 1/ep01.mkv') }]);
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(0);
        fixture.detectChanges();

        expect(host().querySelector('video')?.getAttribute('src')).toBe('blob:copie-locale');
      });
    });

    it('changer de média libère l’URL du fichier local', async () => {
      loadLocal();
      probe.mockResolvedValue({ duration: 5423.48, kind: 'video' });
      await pick('film.mp4');

      receive(playback({ mediaId: 'm2' }));
      http.expectOne('/api/media/m2/url').flush({ url: '/u2', expiresAt: '', media: media('m2') });

      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:copie-locale');
    });
  });

  describe('chargement du média', () => {
    it('invite à choisir un média tant que le salon n’en a pas', () => {
      expect(host().textContent).toContain('Choisissez un média ci-dessous');
      expect(host().querySelector('audio, video')).toBeNull();
    });

    it('charge l’URL signée du média du salon dans un lecteur, sans les contrôles natifs', () => {
      const changes: (Media | null)[] = [];
      component.mediaChange.subscribe((value) => changes.push(value));

      loadMedia();

      expect(element.tagName).toBe('AUDIO');
      expect(element.getAttribute('src')).toBe('/api/media/m1/stream?token=t');
      // Un seul jeu de contrôles : les nôtres, aussi en plein écran.
      expect(element.hasAttribute('controls')).toBe(false);
      expect(host().querySelector('.now-playing')?.textContent).toContain('Média m1');
      expect(changes.map((value) => value?.id)).toEqual(['m1']);
    });

    it('utilise <video> pour un média vidéo', () => {
      loadMedia(playback(), {}, media('m1', 'video'));

      expect(element.tagName).toBe('VIDEO');
    });

    it('change de média quand le salon en charge un autre', () => {
      loadMedia();

      receive(playback({ mediaId: 'm2' }));
      http.expectOne('/api/media/m2/url').flush({ url: '/u2', expiresAt: '', media: media('m2') });
      fixture.detectChanges();

      expect(host().querySelector('audio')?.getAttribute('src')).toBe('/u2');
    });

    it('ignore la réponse d’un média que le salon a déjà remplacé', () => {
      receive(playback({ mediaId: 'm1' }));
      const first = http.expectOne('/api/media/m1/url');
      receive(playback({ mediaId: 'm2' }));
      const second = http.expectOne('/api/media/m2/url');

      second.flush({ url: '/u2', expiresAt: '', media: media('m2') });
      first.flush({ url: '/u1', expiresAt: '', media: media('m1') });
      fixture.detectChanges();

      expect(component.media()?.id).toBe('m2');
      expect(component.url()).toBe('/u2');
    });

    it('vide le lecteur quand le média en cours est supprimé', () => {
      loadMedia();
      const changes: (Media | null)[] = [];
      component.mediaChange.subscribe((value) => changes.push(value));

      receive(null);

      expect(host().querySelector('audio')).toBeNull();
      expect(changes).toEqual([null]);
    });

    it('affiche le message du serveur quand l’URL est refusée, et permet de réessayer', () => {
      receive(playback());
      http.expectOne('/api/media/m1/url').flush({ message: 'Média inconnu' }, { status: 404, statusText: 'Not Found' });
      fixture.detectChanges();
      expect(host().querySelector('[role="alert"]')?.textContent).toContain('Média inconnu');

      component.retry();
      http.expectOne('/api/media/m1/url').flush({ url: '/u', expiresAt: '', media: media() });
      fixture.detectChanges();

      expect(component.error()).toBe('');
      expect(host().querySelector('audio')).not.toBeNull();
    });

    describe('erreur du lecteur : la cause est lue dans le code HTTP de l’URL', () => {
      const failWith = async (response: Promise<Response>) => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(response);
        loadMedia();
        element.dispatchEvent(new Event('error'));
        await vi.advanceTimersByTimeAsync(0); // laisse la réponse de fetch arriver
        fixture.detectChanges();
        const calls = [...fetchSpy.mock.calls]; // mockRestore efface les appels enregistrés
        fetchSpy.mockRestore();
        return { calls, alert: host().querySelector('[role="alert"]')?.textContent ?? '' };
      };

      it('quota gratuit du jour atteint (403)', async () => {
        const { calls, alert } = await failWith(Promise.resolve(new Response(null, { status: 403 })));

        expect(calls).toEqual([['/api/media/m1/stream?token=t', { headers: { Range: 'bytes=0-0' } }]]);
        expect(alert).toContain('Quota gratuit de lecture du jour atteint');
      });

      it('lien expiré (401)', async () => {
        const { alert } = await failWith(Promise.resolve(new Response(null, { status: 401 })));
        expect(alert).toContain('Le lien de lecture a expiré');
      });

      it('média supprimé (404)', async () => {
        const { alert } = await failWith(Promise.resolve(new Response(null, { status: 404 })));
        expect(alert).toContain("Ce média n'existe plus");
      });

      it('autre cause ou réseau coupé : message générique', async () => {
        const { alert } = await failWith(Promise.reject(new TypeError('Failed to fetch')));
        expect(alert).toContain('Média temporairement indisponible');
      });
    });
  });

  describe('application de l’état partagé', () => {
    it('en pause : se place à la position du salon sans lire', () => {
      loadMedia(playback({ paused: true, position: 42 }));

      expect(fake.currentTime).toBe(42);
      expect(play).not.toHaveBeenCalled();
    });

    it('en lecture : lance le lecteur', () => {
      loadMedia(playback({ paused: false }));

      expect(play).toHaveBeenCalledOnce();
    });

    it('un arrivant tardif démarre à la position courante, pas au début', () => {
      // La lecture a commencé il y a 20 s à la position 100.
      loadMedia(playback({ paused: false, position: 100, updatedAt: NOW - 20_000 }));

      expect(fake.currentTime).toBe(120);
      expect(play).toHaveBeenCalledOnce();
    });

    it('tient compte du décalage d’horloge avec le serveur', () => {
      // L'horloge du serveur avance de 5 s sur l'horloge locale.
      TestBed.inject(SyncService).clockOffset.set(5000);

      loadMedia(playback({ paused: false, position: 100, updatedAt: NOW }));

      expect(fake.currentTime).toBe(105);
    });

    it('une pause du salon arrête le lecteur à la position diffusée', () => {
      loadMedia(playback({ paused: false }));
      fake.currentTime = 30.4;

      receive(playback({ paused: true, position: 30 }));

      expect(pause).toHaveBeenCalled();
      expect(fake.paused).toBe(true);
      expect(fake.currentTime).toBe(30);
    });

    it('un saut décidé par un autre participant déplace ce lecteur', () => {
      loadMedia(playback({ paused: false }));

      receive(playback({ paused: false, position: 150, updatedAt: NOW }));

      expect(fake.currentTime).toBe(150);
      expect(fake.paused).toBe(false);
    });

    it('ne dépasse jamais la durée du média', () => {
      loadMedia(playback({ paused: true, position: 999 }), { duration: 200 });

      expect(fake.currentTime).toBe(200);
    });

    it('attend les métadonnées avant d’appliquer l’état', () => {
      receive(playback({ paused: true, position: 42 }));
      http.expectOne('/api/media/m1/url').flush({ url: '/u', expiresAt: '', media: media() });
      fixture.detectChanges();
      stubElement({ readyState: 0 });
      advance(1000);
      expect(fake.currentTime).toBe(0);

      fake.readyState = 4;
      element.dispatchEvent(new Event('loadedmetadata'));

      expect(fake.currentTime).toBe(42);
    });
  });

  describe('commandes : pas de boucle d’écho', () => {
    it('le bouton Lecture envoie une commande et ne touche pas au lecteur', () => {
      loadMedia(playback({ paused: true }));

      mediaRequest('.controls .main', 'mediaplayrequest');

      expect(commands()).toEqual([{ type: 'play' }]);
      expect(play).not.toHaveBeenCalled();
      expect(fake.paused).toBe(true); // le lecteur attend l'état diffusé par le serveur
    });

    it('média fini : le bouton Lecture repart du début (déplacement à 0, puis lecture)', () => {
      loadMedia(playback({ paused: true, position: 200 }), { currentTime: 200 });

      mediaRequest('.controls .main', 'mediaplayrequest');

      expect(commands()).toEqual([{ type: 'seek', position: 0 }, { type: 'play' }]);
    });

    it('média fini : la touche espace repart aussi du début', () => {
      loadMedia(playback({ paused: true, position: 200 }), { currentTime: 200 });

      component.togglePlay();

      expect(commands()).toEqual([{ type: 'seek', position: 0 }, { type: 'play' }]);
    });

    it('en pause au milieu du média : Lecture reprend là, sans déplacement', () => {
      loadMedia(playback({ paused: true, position: 120 }), { currentTime: 120 });

      mediaRequest('.controls .main', 'mediaplayrequest');

      expect(commands()).toEqual([{ type: 'play' }]);
    });

    it('le bouton Pause envoie une commande pendant la lecture', () => {
      loadMedia(playback({ paused: false }));

      mediaRequest('.controls .main', 'mediapauserequest');

      expect(commands()).toEqual([{ type: 'pause' }]);
    });

    it('appliquer un état reçu ne renvoie aucune commande', () => {
      loadMedia(playback({ paused: false }));

      receive(playback({ paused: true, position: 30 }));
      receive(playback({ paused: false, position: 90, updatedAt: NOW }));
      for (const type of ['play', 'pause', 'seeking', 'seeked', 'timeupdate', 'waiting', 'playing']) {
        element.dispatchEvent(new Event(type));
      }
      advance(3000);

      expect(commands()).toEqual([]);
    });

    it('glisser la barre de temps n’envoie que la dernière position au salon', () => {
      loadMedia(playback({ paused: false }));

      mediaRequest('media-time-range', 'mediaseekrequest', 80);
      mediaRequest('media-time-range', 'mediaseekrequest', 120);
      expect(commands()).toEqual([]);
      expect(component.shownPosition()).toBe(120); // la barre montre déjà la position choisie

      advance(250);

      expect(commands()).toEqual([{ type: 'seek', position: 120 }]);
      expect(fake.currentTime).toBe(0); // le lecteur bougera avec l'état du serveur
    });

    it('boutons −10 s / +10 s : le saut part aussitôt pour tout le salon', () => {
      loadMedia(playback({ paused: true, position: 30 }), { currentTime: 30 });

      mediaRequest('media-seek-forward-button', 'mediaseekrequest', 40);
      mediaRequest('media-seek-backward-button', 'mediaseekrequest', 20);

      expect(commands()).toEqual([
        { type: 'seek', position: 40 },
        { type: 'seek', position: 20 },
      ]);
    });

    it('±10 s part de la position attendue et reste dans le média', () => {
      loadMedia(playback({ paused: true, position: 5 }));

      component.skip(10);
      component.skip(-10);
      receive(playback({ paused: true, position: 195 }));
      component.skip(10);

      expect(commands()).toEqual([
        { type: 'seek', position: 15 },
        { type: 'seek', position: 0 },
        { type: 'seek', position: 200 },
      ]);
    });

    it('la fin du média est signalée une fois, avec la version de l’état', () => {
      loadMedia(playback({ paused: false }));

      element.dispatchEvent(new Event('ended'));

      expect(commands()).toEqual([{ type: 'ended', version: 1, position: 200 }]);
    });

    it('affiche le refus d’une commande par le serveur', async () => {
      loadMedia(playback({ paused: true }));

      component.togglePlay();
      socket.acknowledge('playback:command', { ok: false, message: 'Aucun média chargé' });
      await Promise.resolve();
      fixture.detectChanges();

      expect(host().textContent).toContain('Aucun média chargé');
    });

    it('le volume et le son coupé restent locaux', () => {
      loadMedia(playback({ paused: false }));

      mediaRequest('media-mute-button', 'mediamuterequest');
      expect(fake.muted).toBe(true);
      mediaRequest('media-mute-button', 'mediaunmuterequest');
      expect(fake.muted).toBe(false);

      mediaRequest('media-volume-range', 'mediavolumerequest', 0.4);
      expect(fake.volume).toBe(0.4);
      expect(host().querySelector('media-volume-range')?.getAttribute('mediavolume')).toBe('0.4');
      expect(host().querySelector('media-mute-button')?.getAttribute('mediavolumelevel')).toBe('low');
      expect(socket.emitted.filter((message) => message.event !== 'clock:ping')).toEqual([]);
    });
  });

  describe('correction de la dérive (environ une fois par seconde)', () => {
    /** Lecture commencée à NOW depuis 0 : la position attendue suit l'horloge. */
    const playing = () => loadMedia(playback({ paused: false, position: 0, updatedAt: NOW }));

    it('ne touche à rien sous 0,1 s d’écart', () => {
      playing();
      fake.currentTime = 0.95; // attendu : 1,0 après 1 s

      advance(1000);

      expect(fake.currentTime).toBe(0.95);
      expect(fake.playbackRate).toBe(1);
    });

    it('accélère de 5 % quand le lecteur a entre 0,1 s et 1 s de retard, puis revient à la normale', () => {
      playing();
      fake.currentTime = 0.5; // attendu : 1,0 après 1 s

      advance(1000);
      expect(fake.playbackRate).toBe(1.05);
      expect(fake.currentTime).toBe(0.5); // pas de saut

      fake.currentTime = 1.99; // rattrapé : attendu 2,0 après 2 s
      advance(1000);
      expect(fake.playbackRate).toBe(1);
    });

    it('ralentit de 5 % quand le lecteur est en avance', () => {
      playing();
      fake.currentTime = 1.6;

      advance(1000);

      expect(fake.playbackRate).toBe(0.95);
    });

    it('saute à la bonne position au-delà de 1 s d’écart', () => {
      playing();
      fake.currentTime = 30;

      advance(1000);

      expect(fake.currentTime).toBe(1);
      expect(fake.playbackRate).toBe(1);
    });

    it('relance le lecteur s’il a été arrêté en dehors du salon', () => {
      playing();
      fake.paused = true; // touche multimédia du clavier, par exemple
      play.mockClear();

      advance(1000);

      expect(play).toHaveBeenCalledOnce();
      expect(commands()).toEqual([]);
    });

    it('ne corrige rien quand le salon est en pause', () => {
      loadMedia(playback({ paused: true, position: 10 }));

      advance(5000);

      expect(fake.currentTime).toBe(10);
      expect(play).not.toHaveBeenCalled();
    });
  });

  describe('buffering', () => {
    const playing = () => loadMedia(playback({ paused: false, position: 0, updatedAt: NOW }));

    it('ignore un blocage de moins de 0,5 s', () => {
      playing();

      fake.readyState = 2;
      advance(500);
      fake.readyState = 4;
      advance(2000);

      expect(bufferEvents()).toEqual([]);
    });

    it('signale un blocage de plus de 0,5 s, une seule fois, puis sa fin', () => {
      playing();

      fake.readyState = 2;
      advance(1000);
      advance(3000);
      expect(bufferEvents()).toEqual(['buffer:start']);
      expect(host().querySelector('.status')?.textContent).toContain('Mise en mémoire tampon');

      // Le serveur met le salon en pause pour nous attendre.
      receive(playback({ paused: true, position: 0.8 }), [{ id: 'p1', name: 'Alex' }]);
      expect(host().textContent).toContain('Le salon attend Alex');

      fake.readyState = 4;
      advance(250);
      expect(bufferEvents()).toEqual(['buffer:start', 'buffer:end']);
    });

    describe('reprise avec assez d’avance (pas de lecture hachée)', () => {
      /** Blocage signalé à 0,8 s, le salon attend ce participant. */
      const stalledAt = (position: number) => {
        playing();
        fake.currentTime = position;
        fake.bufferedEnd = position;
        fake.readyState = 2;
        advance(1000);
        receive(playback({ paused: true, position }), [{ id: 'p1', name: 'Alex' }]);
        expect(bufferEvents()).toEqual(['buffer:start']);
      };

      it('lecture de nouveau possible mais moins de 8 s d’avance : le salon attend encore', () => {
        stalledAt(10);

        fake.readyState = 4;
        fake.bufferedEnd = 12; // 2 s d'avance
        advance(2000);
        expect(bufferEvents()).toEqual(['buffer:start']);
        expect(host().querySelector('.status')?.textContent).toContain('Mise en mémoire tampon');

        fake.bufferedEnd = 18.5; // 8,5 s d'avance
        advance(250);
        expect(bufferEvents()).toEqual(['buffer:start', 'buffer:end']);
      });

      it('blocages rapprochés : l’avance demandée double (8 s, puis 16 s)', () => {
        stalledAt(10);
        fake.readyState = 4;
        fake.bufferedEnd = 18.5;
        advance(250);
        expect(bufferEvents()).toEqual(['buffer:start', 'buffer:end']);

        // Le salon repart, et bloque de nouveau 20 s plus tard.
        receive(playback({ paused: false, position: 18, updatedAt: Date.now() }));
        fake.currentTime = 18;
        fake.readyState = 2;
        advance(1000);
        expect(bufferEvents()).toEqual(['buffer:start', 'buffer:end', 'buffer:start']);
        receive(playback({ paused: true, position: 18 }), [{ id: 'p1', name: 'Alex' }]);

        fake.readyState = 4;
        fake.bufferedEnd = 18 + 10; // 10 s : assez la première fois, plus maintenant
        advance(1000);
        expect(bufferEvents()).toHaveLength(3);
        fake.bufferedEnd = 18 + 16.5;
        advance(250);
        expect(bufferEvents()).toHaveLength(4);
      });

      it('repart sans attendre l’avance quand la fin du média est chargée', () => {
        stalledAt(195);
        fake.readyState = 4;
        fake.bufferedEnd = 200;
        advance(250);
        expect(bufferEvents()).toEqual(['buffer:start', 'buffer:end']);
      });

      it('repart quand le navigateur a cessé de télécharger (il n’en prendra pas plus)', () => {
        stalledAt(10);
        fake.readyState = 4;
        fake.bufferedEnd = 13;
        fake.networkState = 1; // NETWORK_IDLE
        advance(250);
        expect(bufferEvents()).toEqual(['buffer:start', 'buffer:end']);
      });

      it('repart au plus 40 s après le signalement (le serveur cesse d’attendre à 45 s)', () => {
        stalledAt(10);
        fake.readyState = 4;
        fake.bufferedEnd = 11;
        advance(39_000);
        expect(bufferEvents()).toEqual(['buffer:start']);
        advance(1000); // 40 s après le signalement
        expect(bufferEvents()).toEqual(['buffer:start', 'buffer:end']);
      });

      it('toujours impossible de lire après 40 s : pas de fin de blocage', () => {
        stalledAt(10);
        advance(45_000);
        expect(bufferEvents()).toEqual(['buffer:start']);
      });
    });

    it('ne saute pas pendant un blocage (cela relancerait le chargement)', () => {
      playing();
      fake.readyState = 2;

      advance(5000);

      expect(fake.currentTime).toBe(0);
    });

    it('ne signale rien quand la pause a été décidée par un participant', () => {
      loadMedia(playback({ paused: true, position: 10 }), { readyState: 2 });

      advance(3000);

      expect(bufferEvents()).toEqual([]);
    });

    it('ne signale pas la fin du média comme un blocage, et n’y saute pas en boucle', () => {
      // La lecture atteint la fin du média (200 s) une seconde plus tard.
      loadMedia(playback({ paused: false, position: 199, updatedAt: NOW }));
      fake.currentTime = 200;
      fake.readyState = 2;
      const seeks = vi.fn();
      Object.defineProperty(element, 'currentTime', { configurable: true, get: () => 200, set: seeks });

      advance(5000);

      expect(bufferEvents()).toEqual([]);
      expect(seeks).not.toHaveBeenCalled();
    });
  });

  describe('clic sur l’image et clavier', () => {
    const typed = () => commands() as { type: string; position?: number }[];
    const key = (target: Element, name: string) => {
      const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      fixture.detectChanges();
      return event;
    };

    beforeEach(() => loadMedia(playback({ paused: true, position: 30 }), { currentTime: 30 }, media('m1', 'video')));

    it('un clic sur l’image lance la lecture pour tout le salon (après 250 ms)', () => {
      element.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
      expect(typed()).toEqual([]);

      advance(250);
      expect(typed()).toEqual([{ type: 'play' }]);
    });

    it('un double-clic ne lance pas la lecture (il sert au plein écran)', () => {
      element.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
      element.dispatchEvent(new MouseEvent('click', { detail: 2, bubbles: true }));
      advance(500);

      expect(typed()).toEqual([]);
    });

    it('espace : lecture / pause ; flèches : ±5 s ; J / L : ±10 s, pour tout le salon', () => {
      expect(key(element, ' ').defaultPrevented).toBe(true);
      key(element, 'ArrowRight');
      key(element, 'ArrowLeft');
      key(element, 'l');
      key(element, 'J');

      expect(typed()).toEqual([
        { type: 'play' },
        { type: 'seek', position: 35 },
        { type: 'seek', position: 25 },
        { type: 'seek', position: 40 },
        { type: 'seek', position: 20 },
      ]);
    });

    it('fonctionne partout sur la page, pas seulement sur la vidéo', () => {
      const event = key(document.body, ' ');

      expect(event.defaultPrevented).toBe(true); // la page ne défile pas
      expect(typed()).toEqual([{ type: 'play' }]);
    });

    it('flèches haut / bas : volume local par pas de 5 %, sans commande au salon ; M : son coupé', () => {
      component.volume.set(0.5);
      key(document.body, 'ArrowUp');
      expect(component.volume()).toBe(0.55);
      expect(fake.volume).toBe(0.55);
      key(document.body, 'ArrowDown');
      key(document.body, 'ArrowDown');
      expect(component.volume()).toBe(0.45);

      key(document.body, 'm');
      expect(fake.muted).toBe(true);
      key(document.body, 'ArrowUp'); // monter le son le rétablit
      expect(fake.muted).toBe(false);

      component.volume.set(1);
      key(document.body, 'ArrowUp');
      expect(component.volume()).toBe(1); // jamais au-delà de 100 %
      expect(typed()).toEqual([]);
    });

    it('les flèches marchent aussi après un clic sur un bouton du lecteur', () => {
      key(host().querySelector('media-seek-forward-button')!, 'ArrowRight');

      expect(typed()).toEqual([{ type: 'seek', position: 35 }]);
    });

    it('avec Ctrl / Cmd / Alt, la touche reste au navigateur', () => {
      const event = new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
      expect(typed()).toEqual([]);
    });

    it('F : plein écran du cadre', () => {
      const stage = host().querySelector<HTMLElement>('.stage')!;
      stage.requestFullscreen = vi.fn(() => Promise.resolve());

      key(element, 'f');

      expect(stage.requestFullscreen).toHaveBeenCalled();
    });

    it('pendant une saisie (curseur, discussion) ou espace sur un bouton, les touches ne pilotent pas le lecteur', () => {
      // Le curseur de Media Chrome gère lui-même les flèches ; ses boutons, l'espace.
      const event = key(host().querySelector('media-time-range')!, ' ');
      key(host().querySelector('media-time-range')!, 'ArrowRight');
      key(host().querySelector('media-volume-range')!, 'ArrowUp');
      key(host().querySelector('media-play-button')!, ' ');
      const textarea = document.createElement('textarea');
      document.body.appendChild(textarea);
      key(textarea, 'ArrowLeft');
      key(textarea, ' ');
      textarea.remove();

      expect(event.defaultPrevented).toBe(false);
      expect(typed()).toEqual([]);
    });

    it('sans média dans le lecteur, les touches gardent leur effet normal (défilement)', () => {
      receive(null);
      const event = key(document.body, ' ');

      expect(event.defaultPrevented).toBe(false);
      expect(typed()).toEqual([]);
    });
  });

  describe('lancement automatique : le salon attend que chacun ait chargé le média', () => {
    const ME = { id: 'moi', name: 'Moi' };
    beforeEach(() => {
      TestBed.inject(RoomSessionService).open({
        room: { code: 'K7P2QX', participants: [], expiresAt: '2026-11-26T10:00:00.000Z' },
        participant: ME,
        token: 'jeton',
      });
    });

    it('média chargé et attendu par le salon : « prêt » (buffer:end), répété au plus chaque seconde', () => {
      loadMedia(playback({ paused: true }), {}, media('m1', 'video'));
      receive(playback({ paused: true }), [ME, SAM]);

      advance(250);
      expect(bufferEvents()).toEqual(['buffer:end']);
      advance(500);
      expect(bufferEvents()).toEqual(['buffer:end']);
      advance(500);
      expect(bufferEvents()).toEqual(['buffer:end', 'buffer:end']);

      // Le salon ne nous attend plus : on ne renvoie rien.
      receive(playback({ paused: false, updatedAt: NOW + 1250 }), []);
      advance(3000);
      expect(bufferEvents()).toEqual(['buffer:end', 'buffer:end']);
    });

    it('lecteur en erreur (fichier illisible) : le salon n’attend plus ce participant', () => {
      loadMedia(playback({ paused: true }), { readyState: 0 }, media('m1', 'video'));
      receive(playback({ paused: true }), [ME, SAM]);
      advance(250);
      expect(bufferEvents()).not.toContain('buffer:end'); // rien chargé : pas « prêt »

      element.dispatchEvent(new Event('error'));
      advance(1000);

      expect(bufferEvents()).toContain('buffer:end'); // ... mais on ne fait pas attendre les autres
      const count = bufferEvents().length;
      advance(200); // la surveillance passe toutes les 250 ms : le prochain envoi est dans 1 s
      expect(bufferEvents()).toHaveLength(count); // pas de rafale : au plus une fois par seconde
      receive(playback({ paused: false, updatedAt: NOW + 1250 }), []);
      advance(3000);
      expect(bufferEvents()).toHaveLength(count); // le salon ne nous attend plus : plus rien
    });

    it('tant que le lecteur charge encore, rien n’est envoyé ; seul Sam attendu : rien non plus', () => {
      loadMedia(playback({ paused: true }), { readyState: 2 }, media('m1', 'video'));
      receive(playback({ paused: true }), [ME]);
      advance(250);
      expect(bufferEvents()).not.toContain('buffer:end');

      receive(playback({ paused: true }), [SAM]);
      fake.readyState = 4;
      advance(2000);
      expect(bufferEvents()).not.toContain('buffer:end');
    });
  });

  describe('lecture automatique bloquée par le navigateur', () => {
    /** Le navigateur refuse play() tant que l'utilisateur n'a pas cliqué. */
    const blocked = async () => {
      receive(playback({ paused: false, position: 0, updatedAt: NOW }));
      http.expectOne('/api/media/m1/url').flush({ url: '/u', expiresAt: '', media: media() });
      fixture.detectChanges();
      stubElement();
      play.mockImplementation(() => Promise.reject(new DOMException('bloqué', 'NotAllowedError')));
      element.dispatchEvent(new Event('loadedmetadata'));
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
    };

    it('demande un clic, sans mettre le salon en pause pour buffering', async () => {
      await blocked();

      expect(component.needsGesture()).toBe(true);
      expect(host().querySelector('.gesture')?.textContent).toContain('Cliquer pour rejoindre la lecture');

      fake.readyState = 2;
      advance(3000);
      expect(bufferEvents()).toEqual([]);
    });

    it('après le clic, rejoint la lecture à la position courante du salon', async () => {
      await blocked();
      advance(4000);
      play.mockImplementation(() => {
        fake.paused = false;
        return Promise.resolve();
      });
      play.mockClear();

      host().querySelector<HTMLButtonElement>('.gesture')?.click();
      fixture.detectChanges();

      expect(play).toHaveBeenCalledOnce();
      expect(fake.currentTime).toBe(4);
      expect(host().querySelector('.gesture')).toBeNull();
      expect(commands()).toEqual([]); // rejoindre n'est pas une commande pour le salon
    });
  });

  it('désactive les commandes et l’indique quand la connexion au salon est perdue', () => {
    loadMedia(playback({ paused: false }));

    socket.receive('disconnect', 'transport close');
    fixture.detectChanges();

    expect(host().querySelector('.status')?.textContent).toContain('Reconnexion au salon');
    expect(host().querySelector('.controls .main')?.hasAttribute('disabled')).toBe(true);
    // Une demande malgré tout (clavier sur le composant) : rien n'est envoyé.
    mediaRequest('.controls .main', 'mediapauserequest');
    expect(commands()).toEqual([]);
  });
});
