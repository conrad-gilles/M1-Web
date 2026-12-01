import {
  CHUNK_BYTES,
  FileChannel,
  FileClient,
  HIGH_WATER_BYTES,
  MAX_RANGE_BYTES,
  P2pError,
  RangeSink,
  clampRange,
  serveChannel,
} from './p2p-transfer';

/**
 * Deux faux canaux reliés, comme les deux bouts d'un RTCDataChannel : fiable,
 * ordonné, livraison asynchrone. `bufferedAmount` simule un canal encombré.
 */
function linkedChannels() {
  type Listener = (event?: { data: string | ArrayBuffer }) => void;
  const make = () => {
    const listeners: Record<string, Listener[]> = {};
    const channel = {
      peer: null as unknown as { emit: (type: string, data?: string | ArrayBuffer) => void },
      sent: [] as (string | ArrayBuffer)[],
      bufferedAmount: 0,
      bufferedAmountLowThreshold: 0,
      send(data: string | ArrayBuffer) {
        channel.sent.push(data);
        const copy = typeof data === 'string' ? data : data.slice(0);
        queueMicrotask(() => channel.peer.emit('message', copy));
      },
      addEventListener(type: string, listener: Listener) {
        (listeners[type] ??= []).push(listener);
      },
      emit(type: string, data?: string | ArrayBuffer) {
        for (const listener of listeners[type] ?? []) listener(data === undefined ? undefined : { data });
      },
    };
    return channel;
  };
  const a = make();
  const b = make();
  a.peer = b;
  b.peer = a;
  return { sharer: a, viewer: b };
}

/** Fichier de `size` octets dont chaque octet vaut sa position modulo 251. */
function patternFile(size: number, type = 'video/mp4'): File {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = i % 251;
  return new File([bytes], 'film.mp4', { type });
}

describe('p2p-transfer', () => {
  it('borne une plage au fichier et à 4 Mo, fin incluse', () => {
    expect(clampRange(0, null, 100)).toEqual({ start: 0, end: 99 });
    expect(clampRange(10, 20, 100)).toEqual({ start: 10, end: 20 });
    expect(clampRange(90, 500, 100)).toEqual({ start: 90, end: 99 });
    expect(clampRange(0, null, 10 * MAX_RANGE_BYTES)).toEqual({ start: 0, end: MAX_RANGE_BYTES - 1 });
    expect(clampRange(100, null, 100)).toBeNull();
    expect(clampRange(-1, null, 100)).toBeNull();
  });

  it('donne la taille et le type du fichier partagé', async () => {
    const { sharer, viewer } = linkedChannels();
    serveChannel(sharer as unknown as FileChannel, (id) => (id === 'm1' ? patternFile(1000) : undefined));
    const client = new FileClient(viewer as unknown as FileChannel);

    expect(await client.info('m1')).toEqual({ size: 1000, mime: 'video/mp4' });
  });

  it('envoie exactement les octets demandés, en morceaux de 64 Ko (plus 4 octets : le numéro de la demande)', async () => {
    const { sharer, viewer } = linkedChannels();
    const file = patternFile(3 * CHUNK_BYTES + 123);
    serveChannel(sharer as unknown as FileChannel, () => file);
    const client = new FileClient(viewer as unknown as FileChannel);

    const answer = await client.range('m1', 1000, 2 * CHUNK_BYTES + 50);

    expect({ start: answer.start, end: answer.end, total: answer.total }).toEqual({
      start: 1000,
      end: 2 * CHUNK_BYTES + 50,
      total: file.size,
    });
    expect(answer.bytes.length).toBe(2 * CHUNK_BYTES + 50 - 1000 + 1);
    expect(Array.from(answer.bytes.slice(0, 3))).toEqual([1000 % 251, 1001 % 251, 1002 % 251]);
    expect(answer.bytes[answer.bytes.length - 1]).toBe((2 * CHUNK_BYTES + 50) % 251);
    const binary = sharer.sent.filter((data) => typeof data !== 'string') as ArrayBuffer[];
    expect(binary.every((part) => part.byteLength <= CHUNK_BYTES + 4)).toBe(true);
  });

  it('plage ouverte (« bytes=1000- ») : au plus 4 Mo, le lecteur redemande la suite', async () => {
    const { sharer, viewer } = linkedChannels();
    serveChannel(sharer as unknown as FileChannel, () => patternFile(MAX_RANGE_BYTES + 5000));
    const client = new FileClient(viewer as unknown as FileChannel);

    const answer = await client.range('m1', 1000, null);

    expect(answer.end).toBe(1000 + MAX_RANGE_BYTES - 1);
    expect(answer.bytes.length).toBe(MAX_RANGE_BYTES);
  });

  it('plusieurs demandes à la suite : chacune reçoit ses propres octets', async () => {
    const { sharer, viewer } = linkedChannels();
    serveChannel(sharer as unknown as FileChannel, () => patternFile(10 * CHUNK_BYTES));
    const client = new FileClient(viewer as unknown as FileChannel);

    const [a, b] = await Promise.all([client.range('m1', 0, CHUNK_BYTES * 2), client.range('m1', 500_000, 500_010)]);

    expect(a.bytes[0]).toBe(0);
    expect(Array.from(b.bytes)).toEqual(Array.from({ length: 11 }, (_, i) => (500_000 + i) % 251));
  });

  it('fichier plus partagé (page rechargée) ou plage invalide : erreur explicite', async () => {
    const { sharer, viewer } = linkedChannels();
    serveChannel(sharer as unknown as FileChannel, (id) => (id === 'm1' ? patternFile(100) : undefined));
    const client = new FileClient(viewer as unknown as FileChannel);

    await expect(client.info('autre')).rejects.toEqual(new P2pError('not-shared'));
    await expect(client.range('m1', 500, null)).rejects.toEqual(new P2pError('bad-range'));
  });

  it('attend que le canal se vide quand il est encombré (contre-pression)', async () => {
    const { sharer, viewer } = linkedChannels();
    serveChannel(sharer as unknown as FileChannel, () => patternFile(4 * CHUNK_BYTES));
    const client = new FileClient(viewer as unknown as FileChannel);
    sharer.bufferedAmount = HIGH_WATER_BYTES + 1; // canal plein

    let done = false;
    const answer = client.range('m1', 0, null).then((value) => ((done = true), value));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toBe(false);
    const sentWhileFull = sharer.sent.filter((data) => typeof data !== 'string').length;
    expect(sentWhileFull).toBe(1); // un morceau, puis attente

    sharer.bufferedAmount = 0;
    while (!done) {
      sharer.emit('bufferedamountlow');
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect((await answer).bytes.length).toBe(4 * CHUNK_BYTES);
  });

  it('livre les octets au fil de l’eau, avant la fin de la plage', async () => {
    const { sharer, viewer } = linkedChannels();
    serveChannel(sharer as unknown as FileChannel, () => patternFile(4 * CHUNK_BYTES));
    const client = new FileClient(viewer as unknown as FileChannel);
    sharer.bufferedAmount = HIGH_WATER_BYTES + 1; // l'envoi s'arrête après le premier morceau

    const events: string[] = [];
    const sink: RangeSink = {
      begin: (info) => events.push(`begin ${info.start}-${info.end}/${info.total}`),
      chunk: (bytes) => events.push(`chunk ${bytes.byteLength} ${new Uint8Array(bytes)[0]}`),
      end: () => events.push('end'),
      error: (error) => events.push(`error ${error.code}`),
    };
    client.stream('m1', 0, null, sink);
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Le lecteur a déjà le début, sans attendre le reste.
    expect(events).toEqual([`begin 0-${4 * CHUNK_BYTES - 1}/${4 * CHUNK_BYTES}`, `chunk ${CHUNK_BYTES} 0`]);

    sharer.bufferedAmount = 0;
    sharer.emit('bufferedamountlow');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events.filter((event) => event.startsWith('chunk'))).toHaveLength(4);
    expect(events.at(-1)).toBe('end');
  });

  it('sert d’abord la demande la plus récente (un déplacement passe avant la fin de la plage en cours)', async () => {
    const { sharer, viewer } = linkedChannels();
    serveChannel(sharer as unknown as FileChannel, () => patternFile(MAX_RANGE_BYTES * 2));
    const client = new FileClient(viewer as unknown as FileChannel);
    sharer.bufferedAmount = HIGH_WATER_BYTES + 1;

    const order: string[] = [];
    const first = client.range('m1', 0, null).then(() => order.push('début'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = client.range('m1', MAX_RANGE_BYTES, MAX_RANGE_BYTES + 10).then((answer) => {
      order.push('déplacement');
      return answer;
    });
    sharer.bufferedAmount = 0;
    while (order.length < 2) {
      sharer.emit('bufferedamountlow');
      await new Promise((resolve) => setTimeout(resolve, 1));
    }

    expect(order).toEqual(['déplacement', 'début']);
    expect((await second).bytes[0]).toBe(MAX_RANGE_BYTES % 251);
    await first;
  });

  it('téléchargement (faible priorité) : servi seulement quand aucune lecture n’attend', async () => {
    const { sharer, viewer } = linkedChannels();
    serveChannel(sharer as unknown as FileChannel, () => patternFile(MAX_RANGE_BYTES * 2));
    const client = new FileClient(viewer as unknown as FileChannel);
    sharer.bufferedAmount = HIGH_WATER_BYTES + 1;

    const order: string[] = [];
    const reading = client.range('m1', 0, CHUNK_BYTES * 3).then(() => order.push('lecture'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Le téléchargement arrive après, mais ne passe pas devant la lecture.
    const download = new Promise<void>((resolve, reject) =>
      client.stream(
        'm1',
        MAX_RANGE_BYTES,
        MAX_RANGE_BYTES + 10,
        { begin: () => undefined, chunk: () => undefined, end: () => (order.push('téléchargement'), resolve()), error: reject },
        { low: true },
      ),
    );
    sharer.bufferedAmount = 0;
    while (order.length < 2) {
      sharer.emit('bufferedamountlow');
      await new Promise((resolve) => setTimeout(resolve, 1));
    }

    expect(order).toEqual(['lecture', 'téléchargement']);
    await Promise.all([reading, download]);
  });

  it('une plage annulée par le lecteur n’est plus envoyée', async () => {
    const { sharer, viewer } = linkedChannels();
    serveChannel(sharer as unknown as FileChannel, () => patternFile(MAX_RANGE_BYTES));
    const client = new FileClient(viewer as unknown as FileChannel);
    sharer.bufferedAmount = HIGH_WATER_BYTES + 1;

    const chunk = vi.fn();
    const end = vi.fn();
    const handle = client.stream('m1', 0, null, { begin: vi.fn(), chunk, end, error: vi.fn() });
    await new Promise((resolve) => setTimeout(resolve, 5));
    handle.cancel();
    await new Promise((resolve) => setTimeout(resolve, 5));
    sharer.bufferedAmount = 0;
    sharer.emit('bufferedamountlow');
    await new Promise((resolve) => setTimeout(resolve, 10));

    const binary = sharer.sent.filter((data) => typeof data !== 'string');
    expect(binary.length).toBeLessThanOrEqual(2); // au plus le morceau déjà en route
    expect(sharer.sent).toContain(JSON.stringify({ t: 'end', req: 1 }));
    expect(end).not.toHaveBeenCalled(); // la requête est abandonnée, pas terminée
    expect(chunk.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('plus aucun octet pendant 30 s : demandes en échec et connexion signalée morte', async () => {
    vi.useFakeTimers();
    try {
      const { viewer } = linkedChannels(); // personne ne répond
      const onDead = vi.fn();
      const client = new FileClient(viewer as unknown as FileChannel, 30_000, onDead);

      const error = vi.fn();
      client.stream('m1', 0, null, { begin: vi.fn(), chunk: vi.fn(), end: vi.fn(), error });
      vi.advanceTimersByTime(29_000);
      expect(error).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2_000);

      expect(error).toHaveBeenCalledWith(new P2pError('closed'));
      expect(onDead).toHaveBeenCalledTimes(1);
      // Le client est mort : une nouvelle demande échoue aussitôt.
      await expect(client.info('m1')).rejects.toEqual(new P2pError('closed'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('connexion lente mais vivante : pas d’échec tant que des octets arrivent', async () => {
    vi.useFakeTimers();
    try {
      const { sharer, viewer } = linkedChannels();
      const onDead = vi.fn();
      const client = new FileClient(viewer as unknown as FileChannel, 30_000, onDead);
      const error = vi.fn();
      client.stream('m1', 0, null, { begin: vi.fn(), chunk: vi.fn(), end: vi.fn(), error });

      for (let second = 0; second < 120; second += 10) {
        vi.advanceTimersByTime(10_000);
        const header = new Uint8Array(4 + 10);
        new DataView(header.buffer).setUint32(0, 1);
        viewer.emit('message', header.buffer); // un morceau toutes les 10 s
      }
      expect(error).not.toHaveBeenCalled();
      expect(onDead).not.toHaveBeenCalled();
      void sharer;
    } finally {
      vi.useRealTimers();
    }
  });

  it('canal fermé : les demandes en cours échouent', async () => {
    const { viewer } = linkedChannels();
    const client = new FileClient(viewer as unknown as FileChannel);

    const pending = client.info('m1');
    viewer.emit('close');

    await expect(pending).rejects.toEqual(new P2pError('closed'));
  });
});
