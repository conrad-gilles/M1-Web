import { MediaTreeComponent } from '../media-tree/media-tree';
import { HeaderSlotService } from '../../shared/layout/header-slot.service';
import { Component, input, output } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Media } from '../../shared/models/media.model';
import { Room } from '../../shared/models/room.model';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { SYNC_SOCKET_FACTORY } from '../../shared/services/sync.service';
import { FakeSyncSocket } from '../../shared/testing/fake-sync-socket';
import { MediaLibraryComponent } from '../media-library/media-library';
import { SyncPlayerComponent } from '../sync-player/sync-player';
import { RoomPageComponent } from './room-page';

/** Remplace la bibliothèque : ses requêtes HTTP sont testées dans son propre spec. */
@Component({ selector: 'app-media-library', template: '' })
class MediaLibraryStubComponent {}

/** Remplace l'arborescence des fichiers, testée dans son propre spec. */
@Component({ selector: 'app-media-tree', template: '' })
class MediaTreeStubComponent {
  readonly activeMediaId = input<string | null>(null);
  readonly selected = output<Media>();
}

/** Remplace le lecteur synchronisé, testé dans son propre spec. */
@Component({ selector: 'app-sync-player', template: '' })
class SyncPlayerStubComponent {
  readonly mediaChange = output<Media | null>();
}

const room = (code = 'K7P2QX'): Room => ({
  code,
  participants: [
    { id: 'p1', name: 'Alex' },
    { id: 'p2', name: 'Sam' },
  ],
  expiresAt: '2026-11-16T10:00:00.000Z',
});

const media = (id: string, kind: Media['kind'] = 'audio'): Media => ({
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

describe('RoomPageComponent', () => {
  let fixture: ComponentFixture<RoomPageComponent>;
  let component: RoomPageComponent;
  let http: HttpTestingController;
  let navigate: ReturnType<typeof vi.fn>;
  let snackBar: { open: ReturnType<typeof vi.fn> };
  let confirmSpy: ReturnType<typeof vi.spyOn>;
  let socket: FakeSyncSocket;
  let socketTokens: string[];

  const element = () => fixture.nativeElement as HTMLElement;

  /** Crée la page pour un participant (hôte ou non) et répond au chargement du salon. */
  const create = ({ host = false } = {}) => {
    TestBed.inject(RoomSessionService).open({
      room: room(),
      participant: { id: 'p1', name: 'Alex' },
      token: 'jeton',
      ...(host ? { hostToken: 'secret-hote' } : {}),
    });
    fixture = TestBed.createComponent(RoomPageComponent);
    component = fixture.componentInstance;
    http.expectOne('/api/rooms/current').flush(room());
    fixture.detectChanges();
  };

  /**
   * Le WebSocket reçoit l'état initial : la page passe « en ligne » et relit
   * le salon (rattrape un changement de code manqué pendant la connexion).
   */
  const goOnline = (participants = room().participants, current = room()) => {
    socket.receive('room:state', { version: 0, playback: null, waitingFor: [], participants, serverTime: Date.now() });
    fixture.detectChanges();
    http.expectOne('/api/rooms/current').flush(current);
    fixture.detectChanges();
  };

  beforeEach(() => {
    localStorage.clear();
    navigate = vi.fn().mockResolvedValue(true);
    snackBar = { open: vi.fn() };
    confirmSpy = vi.spyOn(globalThis, 'confirm').mockReturnValue(true);
    socket = new FakeSyncSocket();
    socketTokens = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: SYNC_SOCKET_FACTORY, useValue: (token: string) => (socketTokens.push(token), socket) },
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: Router, useValue: { navigate } },
        { provide: MatSnackBar, useValue: snackBar },
      ],
    }).overrideComponent(RoomPageComponent, {
      remove: { imports: [MediaLibraryComponent, SyncPlayerComponent, MediaTreeComponent] },
      add: { imports: [MediaLibraryStubComponent, SyncPlayerStubComponent, MediaTreeStubComponent] },
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    confirmSpy.mockRestore();
    localStorage.clear();
  });

  it('affiche le code du salon et ses participants', () => {
    create();

    expect(element().querySelector('.code')?.textContent).toContain('K7P2QX');
    const items = Array.from(element().querySelectorAll('.participants li'));
    expect(items.map((li) => li.querySelector('.name')?.textContent)).toEqual(['Alex', 'Sam']);
    expect(items[0].querySelector('.you')?.textContent).toBe('(vous)');
    expect(items[1].querySelector('.you')).toBeNull();
    expect(items[0].querySelector('.avatar')?.textContent).toBe('A');
    expect(component.shareUrl()).toBe(`${location.origin}/rooms/K7P2QX`);
  });

  it('avec l’en-tête de l’application : la barre du salon y va, et en revient en quittant la page', () => {
    const slot = TestBed.inject(HeaderSlotService);
    slot.hasOutlet.set(true);
    create();

    // Plus dans la page : c'est l'en-tête qui l'affiche.
    expect(element().querySelector('.room-bar')).toBeNull();
    expect(slot.content()).not.toBeNull();
    expect(element().classList.contains('bar-in-header')).toBe(true);

    fixture.destroy();
    expect(slot.content()).toBeNull(); // l'en-tête retrouve le nom du site
    slot.hasOutlet.set(false);
  });

  it("affiche le message du serveur quand le salon ne peut pas être chargé", () => {
    TestBed.inject(RoomSessionService).open({ room: room(), participant: { id: 'p1', name: 'Alex' }, token: 'jeton' });
    fixture = TestBed.createComponent(RoomPageComponent);
    http.expectOne('/api/rooms/current').flush({ message: 'Erreur serveur' }, { status: 500, statusText: 'Erreur' });
    fixture.detectChanges();

    expect(element().querySelector('[role="alert"]')?.textContent).toContain('Erreur serveur');
  });

  it("un invité ne voit pas les actions réservées à l'hôte", () => {
    create();

    const labels = Array.from(element().querySelectorAll('.actions button')).map((b) => b.textContent?.trim());
    // « Quitter » est aussi dans le menu, pour les téléphones.
    expect(labels).toEqual(['Copier le lien', 'Quitter', 'Quitter']);
    expect(element().querySelector('details.more')?.classList.contains('guest')).toBe(true);
  });

  it("l'hôte trouve « Changer le code » et « Fermer le salon » dans le menu du salon", () => {
    create({ host: true });

    const more = element().querySelector<HTMLDetailsElement>('details.more')!;
    expect(more.classList.contains('guest')).toBe(false);
    expect(more.querySelector('summary')?.getAttribute('aria-label')).toBe('Options du salon');
    const labels = Array.from(more.querySelectorAll('.menu-panel button')).map((b) => b.textContent?.trim());
    expect(labels).toEqual(['Quitter', 'Changer le code', 'Fermer le salon']);
  });

  it("l'hôte peut changer le code : l'URL de la page suit", () => {
    create({ host: true });

    component.changeCode();
    const request = http.expectOne('/api/rooms/current/code');
    expect(request.request.headers.get('X-Host-Token')).toBe('secret-hote');
    request.flush(room('NEW234'));
    fixture.detectChanges();

    expect(element().querySelector('.code')?.textContent).toContain('NEW234');
    expect(navigate).toHaveBeenCalledWith(['/rooms', 'NEW234'], { replaceUrl: true });
    expect(snackBar.open).toHaveBeenCalledWith('Nouveau code du salon : NEW234', 'OK', expect.anything());
  });

  it("l'hôte ferme le salon après confirmation, puis revient à l'accueil", () => {
    create({ host: true });

    component.closeRoom();
    http.expectOne({ method: 'DELETE', url: '/api/rooms/current' }).flush(null, { status: 204, statusText: 'No Content' });

    expect(confirmSpy).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith(['/']);
    expect(TestBed.inject(RoomSessionService).session()).toBeNull();
  });

  it("n'envoie rien quand la confirmation est refusée", () => {
    create({ host: true });
    confirmSpy.mockReturnValue(false);

    component.closeRoom();
    component.changeCode();
    // http.verify() (afterEach) échoue si une requête a été envoyée
    expect(navigate).not.toHaveBeenCalled();
  });

  it("quitter le salon ferme la session et revient à l'accueil", () => {
    create();

    component.leave();
    http.expectOne('/api/rooms/current/leave').flush(null, { status: 204, statusText: 'No Content' });

    expect(navigate).toHaveBeenCalledWith(['/']);
    expect(TestBed.inject(RoomSessionService).session()).toBeNull();
  });

  describe('copie du lien', () => {
    const clipboard = (writeText: () => Promise<void>) =>
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(writeText) } });

    afterEach(() => Reflect.deleteProperty(navigator, 'clipboard'));

    it('copie le lien du salon et le confirme', async () => {
      create();
      clipboard(() => Promise.resolve());

      await component.copyLink();

      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(`${location.origin}/rooms/K7P2QX`);
      expect(snackBar.open).toHaveBeenCalledWith('Lien du salon copié.', 'OK', expect.anything());
    });

    it('donne le code à partager quand le presse-papiers est refusé', async () => {
      create();
      clipboard(() => Promise.reject(new DOMException('refusé', 'NotAllowedError')));

      await component.copyLink();

      expect(snackBar.open).toHaveBeenCalledWith('Copie impossible. Partagez le code K7P2QX.', 'OK', expect.anything());
    });
  });

  describe('erreurs des actions', () => {
    const serverError = { status: 500, statusText: 'Erreur' };

    it('quitter : affiche l’erreur et reste dans le salon', () => {
      create();

      component.leave();
      http.expectOne('/api/rooms/current/leave').flush({ message: 'Erreur interne du serveur' }, serverError);

      expect(snackBar.open).toHaveBeenCalledWith('Erreur interne du serveur', 'OK', expect.anything());
      expect(component.busy()).toBe(false);
      expect(navigate).not.toHaveBeenCalled();
    });

    it("changer le code : affiche l'erreur et garde l'ancien code", () => {
      create({ host: true });

      component.changeCode();
      http.expectOne('/api/rooms/current/code').flush({}, serverError);

      expect(snackBar.open).toHaveBeenCalledWith('Impossible de changer le code.', 'OK', expect.anything());
      expect(component.code()).toBe('K7P2QX');
      expect(component.busy()).toBe(false);
    });

    it('fermer le salon : affiche le refus du serveur et reste dans le salon', () => {
      create({ host: true });

      component.closeRoom();
      http
        .expectOne({ method: 'DELETE', url: '/api/rooms/current' })
        .flush({ message: "Action réservée à l'hôte du salon" }, { status: 403, statusText: 'Forbidden' });

      expect(snackBar.open).toHaveBeenCalledWith("Action réservée à l'hôte du salon", 'OK', expect.anything());
      expect(TestBed.inject(RoomSessionService).session()).not.toBeNull();
    });

    it('ignore un second clic pendant qu’une action est en cours', () => {
      create({ host: true });

      component.leave();
      component.leave();
      component.changeCode();
      component.closeRoom();

      http.expectOne('/api/rooms/current/leave').flush(null, { status: 204, statusText: 'No Content' });
    });
  });

  describe('temps réel', () => {
    it('ouvre le WebSocket avec le jeton de salon et le ferme en quittant la page', () => {
      create();
      expect(socketTokens).toEqual(['jeton']);

      fixture.destroy();

      expect(socket.disconnected).toBe(true);
    });

    it('affiche les participants réellement connectés', () => {
      create();

      goOnline([{ id: 'p1', name: 'Alex' }]);
      expect(element().querySelector('.participants h2')?.textContent).toContain('Connectés (1)');

      socket.receive('room:participants', [
        { id: 'p1', name: 'Alex' },
        { id: 'p3', name: 'Lou' },
      ]);
      fixture.detectChanges();

      const names = Array.from(element().querySelectorAll('.participants .name')).map((name) => name.textContent);
      expect(names[1]).toBe('Lou');
    });

    it('badge ✓ pour les participants entrés avec un compte, avec un libellé lisible', () => {
      create();
      goOnline([
        { id: 'p1', name: 'Alex', account: false },
        { id: 'p3', name: 'Lou', account: true },
      ]);

      const items = Array.from(element().querySelectorAll('.participants li'));
      expect(items[0].querySelector('.account-mark')).toBeNull();
      const mark = items[1].querySelector('.account-mark')!;
      expect(mark.querySelector('app-icon')?.getAttribute('data-icon')).toBe('check');
      expect(mark.getAttribute('role')).toBe('img');
      expect(mark.getAttribute('aria-label')).toBe('a un compte');
      expect(mark.getAttribute('title')).toBe('a un compte');
    });

    it('choisir un média le charge pour tout le salon, sans toucher au lecteur local', () => {
      create();
      goOnline();

      component.play(media('a'));

      // Lancé pour tout le salon dès que chacun l'a chargé.
      expect(socket.sent('playback:command')[0][0]).toEqual({ type: 'load', mediaId: 'a', autoplay: true });
      // http.verify() (afterEach) garantit qu'aucune URL de lecture n'est demandée ici
    });

    it('un média local est chargé en pause : chacun doit d’abord choisir sa copie', () => {
      create();
      goOnline();

      component.play({ ...media('a'), source: 'local', duration: 120 });

      expect(socket.sent('playback:command')[0][0]).toEqual({ type: 'load', mediaId: 'a', autoplay: false });
    });

    it('affiche le refus du serveur quand le média ne peut pas être chargé', async () => {
      create();
      goOnline();

      component.play(media('a'));
      socket.acknowledge('playback:command', { ok: false, message: 'Média inconnu' });
      await Promise.resolve();

      expect(snackBar.open).toHaveBeenCalledWith('Média inconnu', 'OK', expect.anything());
    });

    it('affiche une notice « qui a fait quoi » pour chaque changement de lecture', () => {
      create();
      goOnline();
      const playback = { mediaId: 'a', paused: true, position: 754, rate: 1, updatedAt: 1_000_000, version: 1 };

      socket.receive('playback:state', {
        version: 1,
        playback,
        waitingFor: [],
        action: 'seek',
        by: { id: 'p2', name: 'Sam' },
      });
      socket.receive('playback:state', {
        version: 2,
        playback: { ...playback, version: 2 },
        waitingFor: [],
        action: 'pause',
        by: { id: 'p1', name: 'Alex' },
      });

      expect(snackBar.open.mock.calls.map((call) => call[0])).toEqual([
        'Sam est allé à 12:34',
        'Vous avez mis en pause',
      ]);
    });

    it('met en évidence dans la liste le média chargé dans le lecteur', () => {
      create();

      component.current.set(media('a'));
      fixture.detectChanges();

      expect(component.current()?.id).toBe('a');
    });

    it('suit un changement de code décidé par l’hôte', () => {
      create();
      goOnline();

      socket.receive('room:updated', room('NEW234'));
      fixture.detectChanges();

      expect(element().querySelector('.code')?.textContent).toContain('NEW234');
      expect(TestBed.inject(RoomSessionService).session()?.code).toBe('NEW234');
      expect(navigate).toHaveBeenCalledWith(['/rooms', 'NEW234'], { replaceUrl: true });
    });

    it('changement de code manqué pendant la connexion : rattrapé dès que le WebSocket est en ligne', () => {
      create();

      // L'hôte a changé le code avant que ce participant ne soit connecté au salon.
      goOnline(room().participants, room('NEW234'));

      expect(element().querySelector('.code')?.textContent).toContain('NEW234');
      expect(TestBed.inject(RoomSessionService).session()?.code).toBe('NEW234');
      expect(navigate).toHaveBeenCalledWith(['/rooms', 'NEW234'], { replaceUrl: true });
    });

    it('après une coupure, la reconnexion relit le salon', () => {
      create();
      goOnline();

      socket.receive('disconnect', 'transport close');
      fixture.detectChanges();
      goOnline(room().participants, room('NEW234')); // le code a changé pendant la coupure

      expect(TestBed.inject(RoomSessionService).session()?.code).toBe('NEW234');
    });

    describe('autre onglet du même navigateur', () => {
      const otherTab = (session: object | null) => {
        if (session) localStorage.setItem('sharing_platform_session', JSON.stringify(session));
        else localStorage.removeItem('sharing_platform_session');
        window.dispatchEvent(new StorageEvent('storage', { key: 'sharing_platform_session' }));
      };

      it("revient à l'accueil quand le salon est quitté dans un autre onglet", () => {
        create();

        otherTab(null);

        expect(navigate).toHaveBeenCalledWith(['/']);
      });

      it("revient à l'accueil quand un autre onglet rejoint un autre salon", () => {
        create();

        otherTab({ code: 'AUTRE2', token: 'autre-jeton', participant: { id: 'p9', name: 'Alex' } });

        expect(navigate).toHaveBeenCalledWith(['/']);
      });

      it('sans message « salon fermé » quand le salon a été quitté dans un autre onglet', () => {
        create();
        goOnline();

        // Le serveur prévient avant que l'autre onglet ait vidé la session.
        socket.receive('room:closed', { reason: 'left' });

        expect(navigate).toHaveBeenCalledWith(['/']);
        expect(navigate).not.toHaveBeenCalledWith(['/'], { queryParams: { closed: 1 } });
        expect(TestBed.inject(RoomSessionService).session()).toBeNull();
      });

      it('reste dans le salon quand un autre onglet ne change que le code', () => {
        create();

        otherTab({ code: 'NEW234', token: 'jeton', participant: { id: 'p1', name: 'Alex' } });

        expect(navigate).not.toHaveBeenCalledWith(['/']);
      });
    });

    it("revient à l'accueil quand le salon est fermé pour tout le monde", () => {
      create();
      goOnline();

      socket.receive('room:closed', { reason: 'closed' });

      expect(TestBed.inject(RoomSessionService).session()).toBeNull();
      expect(navigate).toHaveBeenCalledWith(['/'], { queryParams: { closed: 1 } });
    });
  });
});
