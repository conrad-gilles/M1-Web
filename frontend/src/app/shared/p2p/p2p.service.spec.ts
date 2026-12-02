import { LocalFilesService } from '../services/local-files.service';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { SyncService } from '../services/sync.service';
import { P2pError, RangeSink } from './p2p-transfer';
import { P2pService, WorkerReply } from './p2p.service';

/**
 * Pont entre le service worker et le pair : la page reçoit une requête Range
 * (message + port), répond « c'est moi », puis transmet les octets au fil de
 * l'eau. Le pair (FileClient) est remplacé par un faux.
 */
describe('P2pService : requêtes du service worker', () => {
  let service: P2pService;
  let sink: RangeSink | null;
  let cancel: ReturnType<typeof vi.fn>;
  let stream: ReturnType<typeof vi.fn>;

  /** Envoie une requête comme le service worker ; renvoie les réponses reçues sur le port. */
  function request(page: string, mediaId = 'm1') {
    const { port1, port2 } = new MessageChannel();
    const replies: WorkerReply[] = [];
    port1.onmessage = (event) => replies.push(event.data as WorkerReply);
    const event = new MessageEvent('message', {
      data: { type: 'p2p-range', page, mediaId, start: 100, end: null },
      ports: [port2],
    });
    (service as unknown as { onWorkerRequest(event: MessageEvent): void }).onWorkerRequest(event);
    return { replies, port: port1 };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: SyncService,
          useValue: { signals$: new Subject(), participants: signal([]), sendSignal: vi.fn() },
        },
      ],
    });
    service = TestBed.inject(P2pService);
    sink = null;
    cancel = vi.fn();
    stream = vi.fn((_media: string, _start: number, _end: number | null, given: RangeSink) => {
      sink = given;
      return { cancel };
    });
    const internals = service as unknown as {
      streams: Map<string, { ownerId: string; size: number; mime: string }>;
      clientFor: () => Promise<unknown>;
    };
    internals.streams.set('m1', { ownerId: 'alex', size: 1000, mime: 'video/mp4' });
    internals.clientFor = () => Promise.resolve({ stream });
  });

  it('une requête destinée à une autre page est déclinée', async () => {
    const { replies } = request('autre-page');
    await settle();

    expect(replies).toEqual([{ skip: true }]);
    expect(stream).not.toHaveBeenCalled();
  });

  it('accepte aussitôt, puis transmet début, morceaux et fin au fil de l’eau', async () => {
    const { replies } = request(service.pageId);
    await settle();
    expect(replies).toEqual([{ accept: true }]);
    expect(stream).toHaveBeenCalledWith('m1', 100, null, expect.anything(), { low: false }); // lecture : priorité normale

    sink!.begin({ start: 100, end: 999, total: 1000 });
    sink!.chunk(new Uint8Array([1, 2, 3]).buffer);
    await settle();
    // Le service worker peut déjà répondre au lecteur, avant la fin de la plage.
    expect(replies[1]).toEqual({ begin: { start: 100, end: 999, total: 1000, mime: 'video/mp4' } });
    expect(new Uint8Array((replies[2] as { chunk: ArrayBuffer }).chunk)).toEqual(new Uint8Array([1, 2, 3]));

    sink!.end();
    await settle();
    expect(replies.at(-1)).toEqual({ end: true });
  });

  it('le lecteur abandonne la requête : la plage est annulée chez celui qui partage', async () => {
    const { port } = request(service.pageId);
    await settle();

    port.postMessage({ cancel: true });
    await settle();

    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('transfert en échec : le service worker reçoit le code d’erreur', async () => {
    const { replies } = request(service.pageId);
    await settle();

    sink!.error(new P2pError('closed'));
    await settle();

    expect(replies.at(-1)).toEqual({ error: 'closed' });
  });

  it('mesure le débit reçu et le compare au débit de la vidéo', async () => {
    // Vidéo de 1000 octets sur 4 s : 2000 bit/s.
    expect(service.speed('m1', 4)).toEqual({ received: 0, needed: 0.002 });

    request(service.pageId);
    await settle();
    sink!.chunk(new Uint8Array(625_000).buffer); // 5 Mbit en 5 s : 1 Mbit/s
    await settle();

    expect(service.speed('m1', 4)?.received).toBeCloseTo(1, 5);
    expect(service.speed('inconnu', 4)).toBeNull();
    expect(service.speed('m1', 0)).toBeNull();
  });

  it('salon ouvert dans plusieurs onglets : un onglet qui ne partage pas le média demandé décline l’offre', async () => {
    const sync = TestBed.inject(SyncService) as unknown as { sendSignal: ReturnType<typeof vi.fn> };
    const onSignal = (service as unknown as { onSignal(from: string, data: unknown): Promise<void> }).onSignal.bind(
      service,
    );

    await onSignal('sam', { sdp: { type: 'offer', sdp: 'offre' }, mediaId: 'pas-ici' });

    // Pas de connexion créée : l'onglet qui partage ce média répondra.
    expect(sync.sendSignal).toHaveBeenCalledWith('sam', { error: 'not-shared', mediaId: 'pas-ici' });
    expect((service as unknown as { peers: Map<string, unknown> }).peers.size).toBe(0);
  });

  it('fichiers servis aux autres : les partages directs et les fichiers locaux donnés au salon, rien d’autre', () => {
    const fileFor = (id: string) => (service as unknown as { fileFor(id: string): File | undefined }).fileFor(id);
    const shared = new File(['a'], 'direct.mp4');
    const local = new File(['b'], 'local.mp4');
    service.share('p1', shared);
    TestBed.inject(LocalFilesService).remember('loc', { file: local, info: { duration: 8, kind: 'video' } });

    expect(fileFor('p1')).toBe(shared);
    expect(fileFor('loc')).toBe(local);
    expect(fileFor('autre')).toBeUndefined();
  });

  it('demande du service worker pour un téléchargement : transmise en faible priorité', async () => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => undefined;
    (service as unknown as { onWorkerRequest(event: MessageEvent): void }).onWorkerRequest(
      new MessageEvent('message', {
        data: { type: 'p2p-range', page: service.pageId, mediaId: 'm1', start: 0, end: null, low: true },
        ports: [port2],
      }),
    );
    await settle();

    expect(stream).toHaveBeenCalledWith('m1', 0, null, expect.anything(), { low: true });
  });

  it('média inconnu de cette page : erreur explicite', async () => {
    const { replies } = request(service.pageId, 'inconnu');
    await settle();

    expect(replies).toEqual([{ accept: true }, { error: 'unknown' }]);
  });
});

/**
 * Le service worker n'existe que sur une origine sécurisée (HTTPS ou localhost) :
 * sur http://192.168.x.x, la lecture et le téléchargement directs doivent le dire
 * tout de suite, au lieu d'accuser le réseau après un délai.
 */
describe('P2pService : origine non sécurisée', () => {
  const owner = { id: 'alex', name: 'Alex' };
  const media = { id: 'm1', owner, addedBy: owner, title: 'Clip', originalName: 'clip.mp4' } as never;
  const original = Object.getOwnPropertyDescriptor(window, 'isSecureContext');

  function service(secure: boolean): P2pService {
    Object.defineProperty(window, 'isSecureContext', { value: secure, configurable: true });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: SyncService,
          useValue: { signals$: new Subject(), participants: signal([owner]), sendSignal: vi.fn() },
        },
      ],
    });
    return TestBed.inject(P2pService);
  }

  afterEach(() => {
    if (original) Object.defineProperty(window, 'isSecureContext', original);
    else Reflect.deleteProperty(window, 'isSecureContext');
  });

  it('lecture : échoue aussitôt avec le code « insecure »', async () => {
    const p2p = service(false);
    await expect(p2p.prepare(media)).rejects.toMatchObject({ code: 'insecure' });
    await expect(p2p.prepare(media)).rejects.toBeInstanceOf(P2pError);
  });

  it('téléchargement : même code', async () => {
    await expect(service(false).download(media)).rejects.toMatchObject({ code: 'insecure' });
  });

  it('origine sécurisée sans service worker (navigateur ancien) : « insecure » aussi', async () => {
    const p2p = service(true);
    const had = 'serviceWorker' in navigator;
    if (had) return; // jsdom : pas de service worker, c'est le cas testé ; sinon rien à vérifier ici
    await expect(p2p.prepare(media)).rejects.toMatchObject({ code: 'insecure' });
  });
});
