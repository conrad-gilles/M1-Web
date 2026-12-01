import { P2pError } from './p2p-transfer';

/*
 * Partage direct en qualité adaptée (« diffusion ») : celui qui partage
 * diffuse ce que joue son propre lecteur (captureStream) comme un appel vidéo
 * WebRTC ; la résolution s'adapte toute seule au débit. Le lecteur de celui
 * qui partage suit l'état du salon comme d'habitude : lecture, pause et
 * déplacements demandés par n'importe qui se voient donc chez tout le monde.
 *
 * Signalisation : les messages `p2p:signal` portent `live` (média, rôle de
 * l'émetteur), à côté de `sdp`, `candidate` ou `error`.
 */

/** Serveur STUN public et gratuit, comme pour le transfert de fichier. Pas de TURN. */
const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
/** Sans connexion passé ce délai, la diffusion est jugée impossible. */
const CONNECT_TIMEOUT_MS = 15_000;
/** Après un « pas partagé » d'un onglet, délai laissé à l'onglet qui partage pour répondre. */
const OTHER_TAB_GRACE_MS = 3_000;
/** Débit vidéo maximal : WebRTC descend en dessous si la connexion ne suit pas. */
const MAX_VIDEO_BITRATE = 8_000_000;

export interface LiveSignal {
  live: { mediaId: string; by: 'viewer' | 'sharer' };
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  error?: 'not-shared';
}

type Send = (to: string, data: LiveSignal) => void;

interface Connection {
  pc: RTCPeerConnection;
  queued: RTCIceCandidateInit[];
}

/** Élément capturé par celui qui partage, et ce qu'il faut libérer ensuite. */
interface Capture {
  element: HTMLMediaElement;
  stream: MediaStream;
  release: () => void;
}

type CapturableElement = HTMLMediaElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

/**
 * Capture ce que joue l'élément. Firefox (mozCaptureStream) détourne alors le
 * son de l'élément vers le flux : on le rejoue sur place, au volume de
 * l'élément, pour que celui qui partage entende toujours.
 */
export function captureElement(element: HTMLMediaElement): Capture {
  const capturable = element as CapturableElement;
  if (typeof capturable.captureStream === 'function') {
    return { element, stream: capturable.captureStream(), release: () => undefined };
  }
  if (typeof capturable.mozCaptureStream !== 'function') throw new P2pError('failed');
  const stream = capturable.mozCaptureStream();
  const local = new Audio();
  local.srcObject = stream;
  const mirror = () => {
    local.volume = element.volume;
    local.muted = element.muted;
  };
  mirror();
  element.addEventListener('volumechange', mirror);
  void local.play().catch(() => undefined);
  return {
    element,
    stream,
    release: () => {
      element.removeEventListener('volumechange', mirror);
      local.pause();
      local.srcObject = null;
    },
  };
}

export class LiveSharing {
  // --- Celui qui partage ----------------------------------------------------------
  /** Média diffusable par ce participant et l'élément qui le joue. */
  private source: { mediaId: string; element: () => HTMLMediaElement | null } | null = null;
  private capture: Capture | null = null;
  /** Une connexion par spectateur. */
  private readonly served = new Map<string, Connection>();

  // --- Spectateur -------------------------------------------------------------------
  private watching:
    | (Connection & {
        ownerId: string;
        mediaId: string;
        fail: (error: P2pError) => void;
        /** Un onglet a répondu « pas partagé » : on attend encore celui qui partage. */
        notShared?: ReturnType<typeof setTimeout>;
      })
    | null = null;

  constructor(
    private readonly send: Send,
    private readonly capturer: (element: HTMLMediaElement) => Capture = captureElement,
  ) {}

  /** Celui qui partage : ce média peut être diffusé depuis cet élément (null : plus rien). */
  setSource(mediaId: string | null, element?: () => HTMLMediaElement | null): void {
    if (this.source?.mediaId === mediaId) {
      if (element) this.source.element = element;
      return;
    }
    this.source = mediaId && element ? { mediaId, element } : null;
    // Autre média : les diffusions en cours n'ont plus de sens.
    for (const connection of this.served.values()) connection.pc.close();
    this.served.clear();
    this.capture?.release();
    this.capture = null;
  }

  /**
   * Spectateur : ouvre la diffusion du média et renvoie le flux à afficher.
   * `onLost` est appelé si la connexion tombe ensuite.
   */
  watch(mediaId: string, ownerId: string, onLost: () => void): Promise<MediaStream> {
    this.stopWatching();
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const stream = new MediaStream();
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.addEventListener('track', (event) => stream.addTrack(event.track));
    pc.addEventListener('icecandidate', (event) => {
      if (event.candidate) this.send(ownerId, { live: { mediaId, by: 'viewer' }, candidate: event.candidate.toJSON() });
    });

    return new Promise<MediaStream>((resolve, reject) => {
      let settled = false;
      const fail = (error: P2pError) => {
        if (this.watching?.pc === pc) this.stopWatching();
        if (settled) return onLost();
        settled = true;
        clearTimeout(timer);
        reject(error);
      };
      const timer = setTimeout(() => fail(new P2pError('failed')), CONNECT_TIMEOUT_MS);
      this.watching = { pc, queued: [], ownerId, mediaId, fail };
      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'connected' && !settled) {
          settled = true;
          clearTimeout(timer);
          console.debug('[P2P] Diffusion reçue de', ownerId);
          resolve(stream);
        } else if (pc.connectionState === 'failed') {
          fail(new P2pError('closed'));
        }
      });
      void (async () => {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.send(ownerId, { live: { mediaId, by: 'viewer' }, sdp: pc.localDescription!.toJSON() });
      })().catch(() => fail(new P2pError('failed')));
    });
  }

  stopWatching(): void {
    this.watching?.pc.close();
    this.watching = null;
  }

  /** Message de diffusion reçu (offre, réponse, candidat, erreur). */
  async onSignal(from: string, signal: LiveSignal): Promise<void> {
    if (signal.live.by === 'viewer') return this.onViewerSignal(from, signal);

    const watching = this.watching;
    if (!watching || watching.ownerId !== from || watching.mediaId !== signal.live.mediaId) return;
    if (signal.error) {
      // Celui qui partage a peut-être le salon ouvert dans plusieurs onglets : un
      // onglet qui ne partage pas ce média répond « pas partagé » ; on laisse le
      // temps à celui qui le partage de répondre avant d'abandonner.
      if (watching.pc.remoteDescription || watching.notShared) return;
      const code = signal.error;
      watching.notShared = setTimeout(() => {
        if (this.watching === watching && !watching.pc.remoteDescription) watching.fail(new P2pError(code));
      }, OTHER_TAB_GRACE_MS);
      return;
    }
    if (signal.sdp?.type === 'answer') {
      await watching.pc.setRemoteDescription(signal.sdp);
      for (const candidate of watching.queued.splice(0)) await watching.pc.addIceCandidate(candidate);
    } else if (signal.candidate) {
      if (watching.pc.remoteDescription) await watching.pc.addIceCandidate(signal.candidate);
      else watching.queued.push(signal.candidate);
    }
  }

  /** Celui qui partage : un spectateur demande la diffusion. */
  private async onViewerSignal(from: string, signal: LiveSignal): Promise<void> {
    const mediaId = signal.live.mediaId;
    if (signal.sdp?.type === 'offer') {
      this.served.get(from)?.pc.close();
      this.served.delete(from);
      const element = this.source?.mediaId === mediaId ? this.source.element() : null;
      if (!element) return this.send(from, { live: { mediaId, by: 'sharer' }, error: 'not-shared' });

      if (this.capture?.element !== element) {
        this.capture?.release();
        this.capture = this.capturer(element);
      }
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      const connection: Connection = { pc, queued: [] };
      this.served.set(from, connection);
      pc.addEventListener('icecandidate', (event) => {
        if (event.candidate) this.send(from, { live: { mediaId, by: 'sharer' }, candidate: event.candidate.toJSON() });
      });
      pc.addEventListener('connectionstatechange', () => {
        if ((pc.connectionState === 'failed' || pc.connectionState === 'closed') && this.served.get(from) === connection) {
          this.served.delete(from);
        }
      });
      await pc.setRemoteDescription(signal.sdp);
      for (const track of this.capture.stream.getTracks()) pc.addTrack(track, this.capture.stream);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.send(from, { live: { mediaId, by: 'sharer' }, sdp: pc.localDescription!.toJSON() });
      await this.raiseBitrate(pc);
      for (const candidate of connection.queued.splice(0)) await pc.addIceCandidate(candidate);
      return;
    }
    const connection = this.served.get(from);
    if (!connection || !signal.candidate) return;
    if (connection.pc.remoteDescription) await connection.pc.addIceCandidate(signal.candidate);
    else connection.queued.push(signal.candidate);
  }

  /** Autorise une bonne qualité quand la connexion le permet (WebRTC s'adapte en dessous). */
  private async raiseBitrate(pc: RTCPeerConnection): Promise<void> {
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== 'video') continue;
      try {
        const parameters = sender.getParameters();
        parameters.encodings = parameters.encodings?.length ? parameters.encodings : [{}];
        parameters.encodings[0].maxBitrate = MAX_VIDEO_BITRATE;
        await sender.setParameters(parameters);
      } catch {
        // Certains navigateurs refusent avant la négociation : le débit par défaut s'applique.
      }
    }
  }
}
