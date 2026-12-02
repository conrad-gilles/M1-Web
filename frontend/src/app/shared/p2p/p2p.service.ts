import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Media } from '../models/media.model';
import { SyncService } from '../services/sync.service';
import { LocalFilesService } from '../services/local-files.service';
import { LiveSharing, LiveSignal } from './p2p-live';
import { FileChannel, FileClient, P2pError, STALL_MS, serveChannel } from './p2p-transfer';
import { randomId } from '../ids/random-id';

/** Serveur STUN public et gratuit : il aide deux navigateurs à se trouver. Pas de TURN (payant). */
const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
/** Sans canal ouvert passé ce délai, la connexion directe est jugée impossible. */
const CONNECT_TIMEOUT_MS = 15_000;
/** Adresse que le lecteur charge ; le service worker la sert depuis le pair. */
const STREAM_PREFIX = '/p2p-stream/';
/** Adresse d'un téléchargement direct ; le service worker l'enregistre au fil de l'eau. */
const DOWNLOAD_PREFIX = '/p2p-download/';
/** Fenêtre de mesure du débit reçu. */
const SPEED_WINDOW_MS = 5_000;
/** Après un « pas partagé » d'un onglet, délai laissé à l'onglet qui partage pour répondre. */
export const OTHER_TAB_GRACE_MS = 3_000;
/** Le service worker doit contrôler la page avant ce délai (sinon : échec explicite). */
const WORKER_TIMEOUT_MS = 10_000;

/** Messages de la page vers le service worker, pour une requête Range du lecteur. */
export type WorkerReply =
  | { skip: true }
  | { accept: true }
  | { begin: { start: number; end: number; total: number; mime: string } }
  | { chunk: ArrayBuffer }
  | { end: true }
  | { error: string };

interface Peer {
  connection: RTCPeerConnection;
  /** Spectateur : client du canal vers celui qui partage. */
  client?: Promise<FileClient>;
  /** Spectateur : abandonne la connexion en cours d'ouverture. */
  fail?: (error: P2pError) => void;
  /** Spectateur : un onglet a répondu « pas partagé », on attend encore celui qui partage. */
  notShared?: ReturnType<typeof setTimeout>;
  /** Candidats ICE arrivés avant la description distante. */
  queued: RTCIceCandidateInit[];
}

/**
 * Signalisation du canal de données. L'offre porte le média voulu : quand le
 * participant qui partage a le salon ouvert dans plusieurs onglets, chacun la
 * reçoit, et seul l'onglet qui partage ce média répond (les autres répondent
 * `not-shared`).
 */
type Signal = {
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  mediaId?: string;
  error?: 'not-shared';
};

/**
 * Partage direct (P2P) entre navigateurs, sans serveur pour le fichier :
 *
 * - celui qui partage garde ses fichiers ici (`share`) et répond aux demandes
 *   d'octets reçues sur un canal de données WebRTC (voir p2p-transfer.ts) ;
 * - le spectateur ouvre la connexion (offre WebRTC relayée par Socket.IO),
 *   puis son lecteur charge `/p2p-stream/<média>` : le service worker
 *   (public/p2p-sw.js) transforme chaque requête Range du lecteur en demande
 *   d'octets au pair. Mise en mémoire tampon, déplacement et qualité
 *   d'origine sont donc ceux d'un fichier ordinaire.
 */
@Injectable({ providedIn: 'root' })
export class P2pService {
  private readonly sync = inject(SyncService);
  private readonly localFiles = inject(LocalFilesService);
  /** Fichiers partagés par ce participant : identifiant de média -> fichier. */
  private readonly shared = new Map<string, File>();
  private readonly peers = new Map<string, Peer>();
  /** Médias en lecture chez ce spectateur : identifiant -> qui partage et taille. */
  private readonly streams = new Map<string, { ownerId: string; size: number; mime: string }>();
  /** Octets reçus récemment par média (instant, taille), pour mesurer le débit. */
  private readonly received = new Map<string, { at: number; bytes: number }[]>();
  /** Qualité adaptée : diffusion de ce que joue le lecteur (voir p2p-live.ts). */
  private readonly live = new LiveSharing((to, data) => this.sync.sendSignal(to, data));
  /** Identifiant de cette page, pour que le service worker s'adresse à elle. */
  readonly pageId = randomId();
  private worker?: Promise<void>;

  constructor() {
    this.sync.signals$.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(({ from, data }) => {
      const signal = data as Signal | LiveSignal;
      const handled =
        'live' in signal && signal.live ? this.live.onSignal(from, signal) : this.onSignal(from, signal as Signal);
      void handled.catch((error) => console.error('[P2P] Signal ignoré', error));
    });
    navigator.serviceWorker?.addEventListener('message', (event) => this.onWorkerRequest(event));
    // Les messages du service worker sont distribués tout de suite, même avant la fin du chargement.
    navigator.serviceWorker?.startMessages?.();
  }

  // --- Celui qui partage ---------------------------------------------------------------

  share(mediaId: string, file: File): void {
    this.shared.set(mediaId, file);
  }

  sharedFile(mediaId: string): File | undefined {
    return this.shared.get(mediaId);
  }

  /**
   * Fichier que les autres peuvent lire ou télécharger depuis cette page : un
   * partage direct, ou un fichier local que ce participant a donné au salon
   * (ou choisi pour un média local). Rien d'autre de l'appareil.
   */
  private fileFor(mediaId: string): File | undefined {
    return this.shared.get(mediaId) ?? this.localFiles.get(mediaId)?.file;
  }

  // --- Téléchargement direct (P2P) --------------------------------------------------------

  /**
   * Télécharge le fichier d'un autre participant directement depuis son
   * appareil (partage direct, ou fichier local qu'il a ajouté) : rien ne passe
   * par le serveur ni par le stockage. Le navigateur l'enregistre au fil de
   * l'eau (service worker), sans le garder en mémoire. Échoue avec une P2pError.
   */
  async download(media: Media): Promise<void> {
    const ownerId = (media.owner ?? media.addedBy)?.id;
    if (!ownerId) throw new P2pError('failed');
    if (!this.sync.participants().some((participant) => participant.id === ownerId)) throw new P2pError('offline');
    await this.ensureWorker();
    const client = await this.clientFor(ownerId, media.id);
    const { size, mime } = await client.info(media.id);
    this.streams.set(media.id, { ownerId, size, mime });
    const name = media.originalName.split('/').pop() || media.title;
    const url = `${DOWNLOAD_PREFIX}${encodeURIComponent(media.id)}?page=${this.pageId}&name=${encodeURIComponent(name)}`;
    // Le cadre caché ouvre l'adresse ; le service worker répond « pièce jointe » :
    // le navigateur enregistre le fichier pendant qu'il arrive.
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.src = url;
    document.body.appendChild(frame);
    console.debug('[P2P] Téléchargement direct de', media.id, 'depuis', ownerId);
  }

  // --- Spectateur --------------------------------------------------------------------------

  /**
   * Prépare la lecture d'un média partagé par un autre participant : service
   * worker actif, connexion directe ouverte, taille du fichier connue.
   * Renvoie l'adresse à donner au lecteur. Échoue avec une P2pError.
   */
  async prepare(media: Media): Promise<string> {
    const ownerId = media.owner?.id;
    if (!ownerId) throw new P2pError('failed');
    if (!this.sync.participants().some((participant) => participant.id === ownerId)) throw new P2pError('offline');
    await this.ensureWorker();
    const client = await this.clientFor(ownerId, media.id);
    const { size, mime } = await client.info(media.id);
    this.streams.set(media.id, { ownerId, size, mime });
    return `${STREAM_PREFIX}${media.id}?page=${this.pageId}`;
  }

  /**
   * Débit reçu ces dernières secondes et débit moyen de la vidéo (taille ÷
   * durée), en Mbit/s. Null si le média n'est pas lu en direct ici.
   */
  speed(mediaId: string, duration: number): { received: number; needed: number } | null {
    const stream = this.streams.get(mediaId);
    if (!stream || duration <= 0) return null;
    const since = Date.now() - SPEED_WINDOW_MS;
    const samples = (this.received.get(mediaId) ?? []).filter((sample) => sample.at >= since);
    this.received.set(mediaId, samples);
    const bytes = samples.reduce((total, sample) => total + sample.bytes, 0);
    return {
      received: (bytes * 8) / (SPEED_WINDOW_MS / 1000) / 1e6,
      needed: (stream.size * 8) / duration / 1e6,
    };
  }

  private countReceived(mediaId: string, bytes: number): void {
    const samples = this.received.get(mediaId) ?? [];
    samples.push({ at: Date.now(), bytes });
    // Une fenêtre courte suffit : on ne garde pas d'historique.
    while (samples.length && samples[0].at < Date.now() - SPEED_WINDOW_MS) samples.shift();
    this.received.set(mediaId, samples);
  }

  // --- Qualité adaptée (diffusion) ---------------------------------------------------

  /** Celui qui partage : son lecteur joue ce média et peut le diffuser (null : plus rien). */
  setLiveSource(mediaId: string | null, element?: () => HTMLMediaElement | null): void {
    this.live.setSource(mediaId, element);
  }

  /**
   * Spectateur : reçoit la diffusion du média par celui qui le partage.
   * `onLost` est appelé si la connexion tombe ensuite. Échoue avec une P2pError.
   */
  watchLive(media: Media, onLost: () => void): Promise<MediaStream> {
    const ownerId = media.owner?.id;
    if (!ownerId) return Promise.reject(new P2pError('failed'));
    if (!this.sync.participants().some((participant) => participant.id === ownerId)) {
      return Promise.reject(new P2pError('offline'));
    }
    return this.live.watch(media.id, ownerId, onLost);
  }

  stopLive(): void {
    this.live.stopWatching();
  }

  /** Oublie la connexion à un pair (pour réessayer après un échec). */
  forget(ownerId: string): void {
    this.peers.get(ownerId)?.connection.close();
    this.peers.delete(ownerId);
  }

  private clientFor(ownerId: string, mediaId?: string): Promise<FileClient> {
    const existing = this.peers.get(ownerId);
    if (existing?.client) return existing.client;

    const peer = this.newPeer(ownerId);
    const channel = peer.connection.createDataChannel('fichier', { ordered: true });
    channel.binaryType = 'arraybuffer';
    peer.client = new Promise<FileClient>((resolve, reject) => {
      const timer = setTimeout(() => {
        console.warn('[P2P] Connexion directe impossible avec', ownerId);
        peer.fail?.(new P2pError('failed'));
      }, CONNECT_TIMEOUT_MS);
      peer.fail = (error) => {
        clearTimeout(timer);
        clearTimeout(peer.notShared);
        if (this.peers.get(ownerId) === peer) this.forget(ownerId);
        reject(error);
      };
      channel.addEventListener('open', () => {
        clearTimeout(timer);
        clearTimeout(peer.notShared);
        console.debug('[P2P] Canal ouvert avec', ownerId);
        // Canal fermé ou muet : on oublie cette connexion, la suivante en ouvre une neuve.
        const onDead = () => {
          if (this.peers.get(ownerId) === peer) this.forget(ownerId);
        };
        resolve(new FileClient(channel as unknown as FileChannel, STALL_MS, onDead));
      });
    });
    peer.client.catch(() => undefined); // l'erreur est remontée par prepare()

    void (async () => {
      const offer = await peer.connection.createOffer();
      await peer.connection.setLocalDescription(offer);
      this.sync.sendSignal(ownerId, { sdp: peer.connection.localDescription!.toJSON(), mediaId });
    })();
    return peer.client;
  }

  private newPeer(remoteId: string): Peer {
    const connection = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const peer: Peer = { connection, queued: [] };
    connection.addEventListener('icecandidate', (event) => {
      if (event.candidate) this.sync.sendSignal(remoteId, { candidate: event.candidate.toJSON() });
    });
    connection.addEventListener('connectionstatechange', () => {
      if (connection.connectionState === 'failed' || connection.connectionState === 'closed') {
        if (this.peers.get(remoteId) === peer) this.peers.delete(remoteId);
      }
    });
    this.peers.set(remoteId, peer);
    return peer;
  }

  /** Offre, réponse et candidats relayés par le serveur. */
  private async onSignal(from: string, data: Signal): Promise<void> {
    if (data.sdp?.type === 'offer') {
      // Ce participant a peut-être le salon ouvert dans plusieurs onglets : seul
      // celui qui partage le média demandé répond (sans toucher à ses connexions).
      if (data.mediaId && !this.fileFor(data.mediaId)) {
        this.sync.sendSignal(from, { error: 'not-shared', mediaId: data.mediaId });
        return;
      }
      // Un spectateur se connecte à ce participant : on répond et on sert ses demandes.
      this.forget(from);
      const peer = this.newPeer(from);
      peer.connection.addEventListener('datachannel', (event) => {
        event.channel.binaryType = 'arraybuffer';
        serveChannel(event.channel as unknown as FileChannel, (mediaId) => this.fileFor(mediaId));
      });
      await peer.connection.setRemoteDescription(data.sdp);
      await this.flushCandidates(peer);
      const answer = await peer.connection.createAnswer();
      await peer.connection.setLocalDescription(answer);
      this.sync.sendSignal(from, { sdp: peer.connection.localDescription!.toJSON() });
      return;
    }
    const peer = this.peers.get(from);
    if (!peer) return;
    if (data.error === 'not-shared') {
      // Un onglet qui ne partage pas ce média : on laisse le temps à celui qui le partage.
      if (peer.connection.remoteDescription || peer.notShared) return;
      peer.notShared = setTimeout(() => {
        if (this.peers.get(from) === peer && !peer.connection.remoteDescription) {
          peer.fail?.(new P2pError('not-shared'));
        }
      }, OTHER_TAB_GRACE_MS);
      return;
    }
    if (data.sdp?.type === 'answer') {
      await peer.connection.setRemoteDescription(data.sdp);
      await this.flushCandidates(peer);
    } else if (data.candidate) {
      if (peer.connection.remoteDescription) await peer.connection.addIceCandidate(data.candidate);
      else peer.queued.push(data.candidate);
    }
  }

  private async flushCandidates(peer: Peer): Promise<void> {
    for (const candidate of peer.queued.splice(0)) await peer.connection.addIceCandidate(candidate);
  }

  // --- Pont avec le service worker -----------------------------------------------------------

  /** Enregistre le service worker et attend qu'il contrôle la page. */
  private ensureWorker(): Promise<void> {
    this.worker ??= (async () => {
      // Service worker et lecture en direct n'existent que sur une origine sécurisée (HTTPS ou
      // localhost) : sur http://192.168.x.x, le dire plutôt que d'accuser le réseau.
      if (!window.isSecureContext || !('serviceWorker' in navigator)) throw new P2pError('insecure');
      await navigator.serviceWorker.register('/p2p-sw.js');
      const registration = await navigator.serviceWorker.ready;
      if (navigator.serviceWorker.controller) return;
      // Page chargée sans lui (première visite, rechargement forcé) : il en prend le contrôle.
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new P2pError('failed')), WORKER_TIMEOUT_MS);
        navigator.serviceWorker.addEventListener(
          'controllerchange',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
        registration.active?.postMessage({ type: 'p2p-claim' });
      });
    })().catch((error) => {
      this.worker = undefined;
      throw error;
    });
    return this.worker;
  }

  /**
   * Le service worker transmet une requête Range du lecteur : on demande ces
   * octets au pair et on les lui passe au fil de l'eau, par le port fourni.
   * Il répond `cancel` si le lecteur abandonne la requête.
   */
  private onWorkerRequest(event: MessageEvent): void {
    const message = event.data as {
      type?: string;
      page?: string;
      mediaId?: string;
      start?: number;
      end?: number | null;
      /** Téléchargement : faible priorité, la lecture passe d'abord. */
      low?: boolean;
    };
    const port = event.ports[0];
    if (message?.type !== 'p2p-range' || !port) return;
    const post = (reply: WorkerReply, transfer: Transferable[] = []) => port.postMessage(reply, transfer);
    if (message.page !== this.pageId) return post({ skip: true });
    post({ accept: true });

    const stream = this.streams.get(message.mediaId ?? '');
    if (!stream) return post({ error: 'unknown' });
    let cancelled = false;
    let handle: { cancel(): void } | null = null;
    port.onmessage = (reply: MessageEvent) => {
      if ((reply.data as { cancel?: boolean })?.cancel) {
        cancelled = true;
        handle?.cancel();
        port.close();
      }
    };
    const fail = (error: unknown) => {
      if (cancelled) return;
      console.warn('[P2P] Octets indisponibles', error);
      post({ error: error instanceof P2pError ? error.code : 'failed' });
      port.close();
    };
    this.clientFor(stream.ownerId)
      .then((client) => {
        if (cancelled) return;
        handle = client.stream(message.mediaId!, message.start ?? 0, message.end ?? null, {
          begin: (info) => post({ begin: { ...info, mime: stream.mime } }),
          chunk: (bytes) => {
            this.countReceived(message.mediaId!, bytes.byteLength);
            post({ chunk: bytes }, [bytes]);
          },
          end: () => {
            post({ end: true });
            port.close();
          },
          error: fail,
        }, { low: message.low === true });
      })
      .catch(fail);
  }
}
