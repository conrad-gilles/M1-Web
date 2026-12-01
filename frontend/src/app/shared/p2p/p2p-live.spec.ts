import { LiveSharing, LiveSignal } from './p2p-live';
import { P2pError } from './p2p-transfer';

/**
 * Faux RTCPeerConnection : seulement ce que LiveSharing utilise. Les vrais
 * échanges WebRTC sont vérifiés de bout en bout (e2e/tests/p2p.spec.js).
 */
class FakePeerConnection extends EventTarget {
  static all: FakePeerConnection[] = [];
  connectionState = 'new';
  localDescription: { toJSON(): RTCSessionDescriptionInit } | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  readonly tracks: MediaStreamTrack[] = [];
  readonly candidates: RTCIceCandidateInit[] = [];
  closed = false;

  constructor() {
    super();
    FakePeerConnection.all.push(this);
  }
  addTransceiver(): void {}
  addTrack(track: MediaStreamTrack): void {
    this.tracks.push(track);
  }
  getSenders(): unknown[] {
    return [];
  }
  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'offre' };
  }
  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: 'réponse' };
  }
  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = { toJSON: () => description };
  }
  async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = description;
  }
  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    this.candidates.push(candidate);
  }
  close(): void {
    this.closed = true;
  }
  /** Simule un changement d'état de la connexion. */
  become(state: string): void {
    this.connectionState = state;
    this.dispatchEvent(new Event('connectionstatechange'));
  }
}

describe('LiveSharing (qualité adaptée)', () => {
  let sent: { to: string; data: LiveSignal }[];
  const send = (to: string, data: LiveSignal) => sent.push({ to, data });
  const track = (kind: string) => ({ kind }) as MediaStreamTrack;
  const capturedStream = { getTracks: () => [track('video'), track('audio')] } as unknown as MediaStream;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    sent = [];
    FakePeerConnection.all = [];
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    vi.stubGlobal(
      'MediaStream',
      class {
        readonly tracks: MediaStreamTrack[] = [];
        addTrack(added: MediaStreamTrack) {
          this.tracks.push(added);
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  describe('celui qui partage', () => {
    const offer = (mediaId = 'm1'): LiveSignal => ({
      live: { mediaId, by: 'viewer' },
      sdp: { type: 'offer', sdp: 'offre' },
    });

    it('rien à diffuser pour ce média : le spectateur est prévenu', async () => {
      const sharing = new LiveSharing(send);

      await sharing.onSignal('sam', offer());

      expect(sent).toEqual([{ to: 'sam', data: { live: { mediaId: 'm1', by: 'sharer' }, error: 'not-shared' } }]);
    });

    it('capture son lecteur une seule fois et répond à chaque spectateur avec ses pistes', async () => {
      const element = document.createElement('video');
      const capturer = vi.fn(() => ({ element, stream: capturedStream, release: vi.fn() }));
      const sharing = new LiveSharing(send, capturer);
      sharing.setSource('m1', () => element);

      await sharing.onSignal('sam', offer());
      await sharing.onSignal('lou', offer());

      expect(capturer).toHaveBeenCalledTimes(1);
      expect(FakePeerConnection.all).toHaveLength(2);
      expect(FakePeerConnection.all[0].tracks.map((added) => added.kind)).toEqual(['video', 'audio']);
      expect(sent.map(({ to, data }) => [to, data.sdp?.type])).toEqual([
        ['sam', 'answer'],
        ['lou', 'answer'],
      ]);
    });

    it('autre média : les diffusions en cours sont fermées et la capture libérée', async () => {
      const element = document.createElement('video');
      const release = vi.fn();
      const sharing = new LiveSharing(send, () => ({ element, stream: capturedStream, release }));
      sharing.setSource('m1', () => element);
      await sharing.onSignal('sam', offer());

      sharing.setSource('m2', () => element);

      expect(FakePeerConnection.all[0].closed).toBe(true);
      expect(release).toHaveBeenCalled();
    });

    it('candidats arrivés avant l’offre traitée : gardés puis ajoutés', async () => {
      const element = document.createElement('video');
      const sharing = new LiveSharing(send, () => ({ element, stream: capturedStream, release: vi.fn() }));
      sharing.setSource('m1', () => element);
      await sharing.onSignal('sam', offer());

      await sharing.onSignal('sam', { live: { mediaId: 'm1', by: 'viewer' }, candidate: { candidate: 'c1' } });

      expect(FakePeerConnection.all[0].candidates).toEqual([{ candidate: 'c1' }]);
    });
  });

  describe('spectateur', () => {
    it('envoie une offre, puis donne le flux une fois connecté', async () => {
      const sharing = new LiveSharing(send);
      const watching = sharing.watch('m1', 'alex', vi.fn());
      await settle();
      expect(sent[0]).toEqual({ to: 'alex', data: { live: { mediaId: 'm1', by: 'viewer' }, sdp: { type: 'offer', sdp: 'offre' } } });

      await sharing.onSignal('alex', { live: { mediaId: 'm1', by: 'sharer' }, sdp: { type: 'answer', sdp: 'réponse' } });
      FakePeerConnection.all[0].become('connected');

      await expect(watching).resolves.toBeDefined();
      expect(FakePeerConnection.all[0].remoteDescription).toEqual({ type: 'answer', sdp: 'réponse' });
    });

    it('celui qui partage ne diffuse plus ce média : échec explicite, après 3 s laissées aux autres onglets', async () => {
      vi.useFakeTimers();
      try {
        const sharing = new LiveSharing(send);
        const watching = sharing.watch('m1', 'alex', vi.fn());
        const result = expect(watching).rejects.toEqual(new P2pError('not-shared'));
        await vi.advanceTimersByTimeAsync(0);

        await sharing.onSignal('alex', { live: { mediaId: 'm1', by: 'sharer' }, error: 'not-shared' });
        await vi.advanceTimersByTimeAsync(2_900);
        expect(FakePeerConnection.all[0].closed).toBe(false);
        await vi.advanceTimersByTimeAsync(200);

        await result;
        expect(FakePeerConnection.all[0].closed).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('salon ouvert dans deux onglets chez celui qui partage : l’onglet qui partage répond, l’autre est ignoré', async () => {
      vi.useFakeTimers();
      try {
        const sharing = new LiveSharing(send);
        const watching = sharing.watch('m1', 'alex', vi.fn());
        await vi.advanceTimersByTimeAsync(0);

        // L'onglet sans le média répond le premier « pas partagé », puis celui qui le partage répond.
        await sharing.onSignal('alex', { live: { mediaId: 'm1', by: 'sharer' }, error: 'not-shared' });
        await sharing.onSignal('alex', { live: { mediaId: 'm1', by: 'sharer' }, sdp: { type: 'answer', sdp: 'réponse' } });
        FakePeerConnection.all[0].become('connected');
        await vi.advanceTimersByTimeAsync(5_000);

        await expect(watching).resolves.toBeDefined();
        expect(FakePeerConnection.all[0].closed).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('aucune connexion en 15 s : échec (réseau trop strict)', async () => {
      vi.useFakeTimers();
      try {
        const sharing = new LiveSharing(send);
        const watching = sharing.watch('m1', 'alex', vi.fn());
        const result = expect(watching).rejects.toEqual(new P2pError('failed'));

        await vi.advanceTimersByTimeAsync(15_000);

        await result;
      } finally {
        vi.useRealTimers();
      }
    });

    it('connexion perdue pendant la lecture : onLost', async () => {
      const onLost = vi.fn();
      const sharing = new LiveSharing(send);
      const watching = sharing.watch('m1', 'alex', onLost);
      await settle();
      FakePeerConnection.all[0].become('connected');
      await watching;

      FakePeerConnection.all[0].become('failed');

      expect(onLost).toHaveBeenCalledTimes(1);
    });

    it('ignore les messages d’un autre participant ou d’un autre média', async () => {
      const sharing = new LiveSharing(send);
      void sharing.watch('m1', 'alex', vi.fn());
      await settle();

      await sharing.onSignal('lou', { live: { mediaId: 'm1', by: 'sharer' }, sdp: { type: 'answer', sdp: 'x' } });
      await sharing.onSignal('alex', { live: { mediaId: 'm2', by: 'sharer' }, sdp: { type: 'answer', sdp: 'x' } });

      expect(FakePeerConnection.all[0].remoteDescription).toBeNull();
      sharing.stopWatching();
    });
  });
});
