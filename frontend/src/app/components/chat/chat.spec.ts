import { ComponentFixture, TestBed } from '@angular/core/testing';
import * as prepare from '../../shared/chat/prepare-image';
import { ChatMessage } from '../../shared/models/chat-message.model';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { SYNC_SOCKET_FACTORY, SyncService } from '../../shared/services/sync.service';
import { FakeSyncSocket } from '../../shared/testing/fake-sync-socket';
import { ChatComponent } from './chat';

const message = (id: string, from: { id: string; name: string }, text: string): ChatMessage => ({
  id,
  from,
  text,
  at: Date.UTC(2026, 10, 25, 20, 15),
});
const ALEX = { id: 'p1', name: 'Alex' };
const SAM = { id: 'p2', name: 'Sam' };

describe('ChatComponent', () => {
  let fixture: ComponentFixture<ChatComponent>;
  let component: ChatComponent;
  let socket: FakeSyncSocket;

  const root = () => fixture.nativeElement as HTMLElement;
  const bubbles = () =>
    Array.from(root().querySelectorAll('.messages li:not(.empty)')).map((li) => ({
      who: li.querySelector('b')?.textContent,
      text: li.querySelector('.text')?.textContent,
      mine: li.classList.contains('mine'),
    }));
  const online = () =>
    socket.receive('room:state', { version: 0, playback: null, waitingFor: [], participants: [], serverTime: 0 });

  beforeEach(() => {
    socket = new FakeSyncSocket();
    TestBed.configureTestingModule({ providers: [{ provide: SYNC_SOCKET_FACTORY, useValue: () => socket }] });
    TestBed.inject(RoomSessionService).open({
      room: { code: 'K7P2QX', participants: [], expiresAt: '2026-11-26T10:00:00.000Z' },
      participant: ALEX,
      token: 'jeton',
    });
    TestBed.inject(SyncService).connect('jeton');
    fixture = TestBed.createComponent(ChatComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => localStorage.clear());

  it('sans message : invite à dire bonjour', () => {
    expect(root().querySelector('h2')?.textContent).toBe('Discussion');
    expect(root().textContent).toContain('Aucun message pour l’instant : dites bonjour !');
  });

  it('affiche l’historique reçu à la connexion, puis chaque nouveau message ; les siens à part', () => {
    online();
    socket.receive('chat:history', [message('m1', SAM, 'Salut !')]);
    socket.receive('chat:message', message('m2', ALEX, 'On lance le film ?'));
    fixture.detectChanges();

    expect(bubbles()).toEqual([
      { who: 'Sam', text: 'Salut !', mine: false },
      { who: 'Vous', text: 'On lance le film ?', mine: true },
    ]);
  });

  it('un message est affiché comme du texte, jamais comme du HTML', () => {
    socket.receive('chat:message', message('m1', SAM, '<img src=x onerror="alert(1)"><b>gras</b>'));
    fixture.detectChanges();

    const text = root().querySelector('.messages .text')!;
    expect(text.textContent).toBe('<img src=x onerror="alert(1)"><b>gras</b>');
    expect(text.querySelector('img, b')).toBeNull();
  });

  it('envoie le message au serveur et vide le champ quand il l’accepte', async () => {
    online();
    component.text.setValue('Bonsoir tout le monde');
    fixture.detectChanges();

    root().querySelector<HTMLButtonElement>('form button[type=submit]')!.click();
    expect(socket.sent('chat:send').map((args) => args[0])).toEqual(['Bonsoir tout le monde']);
    socket.acknowledge('chat:send', { ok: true });
    await Promise.resolve();
    fixture.detectChanges();

    expect(component.text.value).toBe('');
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });

  it('refus du serveur (trop de messages) : message expliqué, le texte est gardé', async () => {
    online();
    component.text.setValue('encore un');

    component.send();
    socket.acknowledge('chat:send', { ok: false, message: 'Trop de messages, patientez un instant' });
    await Promise.resolve();
    fixture.detectChanges();

    expect(root().querySelector('[role="alert"]')?.textContent).toContain('Trop de messages, patientez un instant');
    expect(component.text.value).toBe('encore un');
  });

  it('bouton désactivé pour un message vide ou hors connexion', () => {
    const button = () => root().querySelector<HTMLButtonElement>('form button[type=submit]')!;
    component.text.setValue('bonjour');
    fixture.detectChanges();
    expect(button().disabled).toBe(true); // pas encore connecté au salon

    online();
    fixture.detectChanges();
    expect(button().disabled).toBe(false);

    component.text.setValue('   ');
    fixture.detectChanges();
    expect(button().disabled).toBe(true);
  });

  describe('images et GIF', () => {
    const gif = (size = 10) => new File([new Uint8Array(size)], 'chat.gif', { type: 'image/gif' });
    const createUrl = vi.fn(() => 'blob:image');

    beforeEach(() => {
      vi.spyOn(URL, 'createObjectURL').mockImplementation(createUrl);
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    it('affiche une image reçue (cliquable en grand) avec sa légende ; une image expirée est signalée', () => {
      online();
      socket.receive('chat:history', [
        { ...message('m1', SAM, 'regardez'), image: { type: 'image/gif', size: 3, data: new Uint8Array([1, 2, 3]).buffer } },
        { ...message('m2', SAM, ''), image: { type: 'image/png', size: 3, expired: true } },
      ]);
      fixture.detectChanges();

      const items = root().querySelectorAll('.messages li');
      const img = items[0].querySelector('img')!;
      expect(img.getAttribute('src')).toBe('blob:image');
      expect(img.getAttribute('alt')).toBe('regardez');
      expect(items[0].querySelector('a.image')?.getAttribute('target')).toBe('_blank');
      expect(items[0].querySelector('.text')?.textContent).toBe('regardez');
      expect(items[1].querySelector('img')).toBeNull();
      expect(items[1].textContent).toContain('Image expirée');
      // Une seule adresse par image, même après plusieurs rendus.
      fixture.detectChanges();
      expect(createUrl).toHaveBeenCalledTimes(1);
    });

    it('envoie un GIF tel quel, avec le texte saisi comme légende', async () => {
      online();
      component.text.setValue('  trop drôle ');
      const file = gif();

      const done = component.sendImage(file);
      await vi.waitFor(() => expect(socket.sent('chat:image')).toHaveLength(1));
      const [payload] = socket.sent('chat:image')[0] as [{ data: Blob; caption: string }];
      expect(payload.data).toBe(file);
      expect(payload.caption).toBe('trop drôle');
      socket.acknowledge('chat:image', { ok: true });
      await done;

      expect(component.text.value).toBe('');
    });

    it('image collée dans le champ du message : envoyée', async () => {
      online();
      const file = gif();
      const event = { clipboardData: { files: [file] }, preventDefault: vi.fn() } as unknown as ClipboardEvent;

      component.onPaste(event);
      await vi.waitFor(() => expect(socket.sent('chat:image')).toHaveLength(1));
      socket.acknowledge('chat:image', { ok: true });

      expect(event.preventDefault).toHaveBeenCalled();
    });

    it('texte collé : rien de spécial, il va dans le champ', () => {
      online();
      const event = { clipboardData: { files: [] }, preventDefault: vi.fn() } as unknown as ClipboardEvent;

      component.onPaste(event);

      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(socket.sent('chat:image')).toEqual([]);
    });

    it('GIF de plus de 2 Mo ou image illisible : message clair, rien n’est envoyé', async () => {
      online();
      await component.sendImage(gif(prepare.MAX_IMAGE_BYTES + 1));
      fixture.detectChanges();
      expect(root().querySelector('[role="alert"]')?.textContent).toContain('Image trop lourde');

      // jsdom ne décode aucune image, comme un navigateur face à du HEIC : illisible.
      await component.sendImage(new File(['x'], 'photo.heic', { type: 'image/heic' }));
      fixture.detectChanges();
      expect(root().querySelector('[role="alert"]')?.textContent).toContain('ne sait pas lire cette image');
      expect(socket.sent('chat:image')).toEqual([]);
    });

    it('refus du serveur : son message, traduit', async () => {
      online();
      const done = component.sendImage(gif());
      await vi.waitFor(() => expect(socket.sent('chat:image')).toHaveLength(1));
      socket.acknowledge('chat:image', { ok: false, message: 'Image refusée : PNG, JPEG, WebP ou GIF de 2 Mo au plus' });
      await done;
      fixture.detectChanges();

      expect(root().querySelector('[role="alert"]')?.textContent).toContain('Image refusée');
    });

    it('bouton image : ouvre le choix d’un fichier image', () => {
      online();
      fixture.detectChanges();
      const input = root().querySelector<HTMLInputElement>('input[type=file]')!;
      const click = vi.spyOn(input, 'click').mockImplementation(() => undefined);

      root().querySelector<HTMLButtonElement>('button.attach')!.click();

      expect(click).toHaveBeenCalled();
      expect(input.accept).toBe('image/png,image/jpeg,image/webp,image/gif');
    });
  });

  it('se vide quand on quitte le salon', () => {
    socket.receive('chat:message', message('m1', SAM, 'Salut !'));
    TestBed.inject(SyncService).disconnect();
    fixture.detectChanges();

    expect(bubbles()).toEqual([]);
  });
});
