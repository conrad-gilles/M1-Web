import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Media } from '../models/media.model';
import { SyncService } from '../services/sync.service';
import { LiveSharing, LiveSignal } from './p2p-live';
import { FileChannel, FileClient, P2pError, STALL_MS, serveChannel } from './p2p-transfer';

/** Serveur STUN public et gratuit : il aide deux navigateurs à se trouver. Pas de TURN (payant). */
const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
/** Sans canal ouvert passé ce délai, la connexion directe est jugée impossible. */
const CONNECT_TIMEOUT_MS = 15_000;
/** Adresse que le lecteur charge ; le service worker la sert depuis le pair. */
const STREAM_PREFIX = '/p2p-stream/';
/** Fenêtre de mesure du débit reçu. */
const SPEED_WINDOW_MS = 5_000;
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
  /** Candidats ICE arrivés avant la description distante. */
  queued: RTCIceCandidateInit[];
}

type Signal = { sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit };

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
  readonly pageId = crypto.randomUUID();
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
    const client = await this.clientFor(ownerId);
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

  private clientFor(ownerId: string): Promise<FileClient> {
    const existing = this.peers.get(ownerId);
    if (existing?.client) return existing.client;

    const peer = this.newPeer(ownerId);
    const channel = peer.connection.createDataChannel('fichier', { ordered: true });
    channel.binaryType = 'arraybuffer';
    peer.client = new Promise<FileClient>((resolve, reject) => {
      const timer = setTimeout(() => {
        console.warn('[P2P] Connexion directe impossible avec', ownerId);
        this.forget(ownerId);
        reject(new P2pError('failed'));
      }, CONNECT_TIMEOUT_MS);
      channel.addEventListener('open', () => {
        clearTimeout(timer);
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
      this.sync.sendSignal(ownerId, { sdp: peer.connection.localDescription!.toJSON() });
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
      // Un spectateur se connecte à ce participant : on répond et on sert ses demandes.
      this.forget(from);
      const peer = this.newPeer(from);
      peer.connection.addEventListener('datachannel', (event) => {
        event.channel.binaryType = 'arraybuffer';
        serveChannel(event.channel as unknown as FileChannel, (mediaId) => this.shared.get(mediaId));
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
      if (!('serviceWorker' in navigator)) throw new P2pError('failed');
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
    const message = event.data as { type?: string; page?: string; mediaId?: string; start?: number; end?: number | null };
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
        });
      })
      .catch(fail);
  }
}
