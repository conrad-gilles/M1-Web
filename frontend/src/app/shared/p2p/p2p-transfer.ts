/*
 * Partage direct (P2P) : protocole de transfert sur un canal de données
 * WebRTC, indépendant de WebRTC lui-même (testé avec de faux canaux reliés).
 *
 * Le spectateur demande la taille du fichier (`info`), puis des plages
 * d'octets (`range`), comme le ferait un lecteur vidéo auprès d'un serveur.
 * Celui qui partage répond `begin`, envoie les octets en morceaux binaires de
 * 64 Ko, puis `end`. Chaque morceau commence par le numéro de sa demande
 * (4 octets) : plusieurs demandes peuvent donc être servies en même temps.
 *
 * Pensé pour les connexions lentes (débit montant d'une box) :
 * - le spectateur reçoit les octets au fil de l'eau (`stream`) : la vidéo
 *   démarre dès les premiers morceaux, sans attendre la plage entière ;
 * - la demande la plus récente est servie d'abord (un déplacement dans la
 *   vidéo n'attend pas la fin de la plage précédente) ;
 * - une demande abandonnée par le lecteur est annulée (`cancel`) ;
 * - peu d'octets attendent dans le canal, pour qu'une nouvelle demande passe vite ;
 * - le canal n'est jugé coupé que si plus rien n'arrive pendant STALL_MS.
 */

/** Taille d'un morceau binaire, sans l'en-tête (sûre pour tous les navigateurs). */
export const CHUNK_BYTES = 64 * 1024;
/** En-tête d'un morceau binaire : numéro de la demande (entier 32 bits). */
const HEADER_BYTES = 4;
/** Une requête ne reçoit pas plus que cela : le lecteur redemande la suite. */
export const MAX_RANGE_BYTES = 4 * 1024 * 1024;
/** Au-delà, celui qui partage attend que le canal se vide (contre-pression).
    Petit : une nouvelle demande (déplacement) ne passe pas derrière des Mo déjà en file.
    256 Ko suffisent pour ~20 Mbit/s à 100 ms de latence. */
export const HIGH_WATER_BYTES = 256 * 1024;
const LOW_WATER_BYTES = 64 * 1024;
/** Demandes en cours sans le moindre octet reçu pendant ce délai : canal jugé coupé. */
export const STALL_MS = 30_000;

/** Ce que ce module utilise d'un RTCDataChannel. */
export interface FileChannel {
  send(data: string | ArrayBuffer): void;
  bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  addEventListener(type: 'message', listener: (event: { data: string | ArrayBuffer }) => void): void;
  addEventListener(type: 'bufferedamountlow' | 'close', listener: () => void): void;
}

/**
 * `low` : demande de faible priorité (téléchargement). Celui qui partage sert
 * toujours d'abord les autres (lecture), puis celles-ci.
 */
type RequestBody =
  | { t: 'info'; mediaId: string }
  | { t: 'range'; mediaId: string; start: number; end: number; low?: boolean };
type Request = (RequestBody & { req: number }) | { t: 'cancel'; req: number };
type Reply =
  | { t: 'info'; req: number; size: number; mime: string }
  | { t: 'begin'; req: number; start: number; end: number; total: number }
  | { t: 'end'; req: number }
  | { t: 'error'; req: number; code: 'not-shared' | 'bad-range' };

/** Erreur de transfert, avec un code que l'interface sait expliquer. */
export class P2pError extends Error {
  constructor(readonly code: 'not-shared' | 'bad-range' | 'closed' | 'failed' | 'offline' | 'insecure') {
    super(`Partage direct : ${code}`);
  }
}

/**
 * Plage demandée, bornée au fichier et à MAX_RANGE_BYTES (fin incluse, comme
 * l'en-tête HTTP Range). Null si elle commence après la fin du fichier.
 */
export function clampRange(start: number, end: number | null, size: number): { start: number; end: number } | null {
  if (!Number.isInteger(start) || start < 0 || start >= size) return null;
  const last = Math.min(size - 1, end ?? size - 1, start + MAX_RANGE_BYTES - 1);
  return last < start ? null : { start, end: last };
}

/** Morceau binaire : numéro de la demande puis les octets. */
function frame(req: number, payload: ArrayBuffer): ArrayBuffer {
  const out = new Uint8Array(HEADER_BYTES + payload.byteLength);
  new DataView(out.buffer).setUint32(0, req);
  out.set(new Uint8Array(payload), HEADER_BYTES);
  return out.buffer;
}

// --- Côté celui qui partage -----------------------------------------------------------

interface Job {
  req: number;
  file: File;
  /** Prochain octet à envoyer. */
  offset: number;
  /** Dernier octet (inclus). */
  end: number;
  cancelled: boolean;
  /** Téléchargement : servi seulement quand aucune lecture n'attend. */
  low: boolean;
}

/**
 * Répond aux demandes reçues sur un canal, à partir des fichiers partagés
 * (`fileFor` : identifiant de média -> fichier, ou undefined s'il n'est plus
 * partagé, par exemple après un rechargement de la page).
 */
export function serveChannel(channel: FileChannel, fileFor: (mediaId: string) => File | undefined): void {
  channel.bufferedAmountLowThreshold = LOW_WATER_BYTES;
  /** Plages en cours d'envoi, de la plus ancienne à la plus récente. */
  const jobs: Job[] = [];
  let closed = false;
  let pumping = false;
  let wakeDrained: (() => void) | null = null;

  channel.addEventListener('close', () => {
    closed = true;
    jobs.length = 0;
    wakeDrained?.();
  });
  channel.addEventListener('bufferedamountlow', () => wakeDrained?.());

  const reply = (message: Reply) => channel.send(JSON.stringify(message));
  const drained = () =>
    channel.bufferedAmount <= HIGH_WATER_BYTES
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          wakeDrained = () => {
            wakeDrained = null;
            resolve();
          };
        });

  const finish = (job: Job, message: Reply) => {
    jobs.splice(jobs.indexOf(job), 1);
    if (!closed) reply(message);
  };

  /** Envoie les morceaux, un à la fois, toujours pour la demande la plus récente. */
  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    try {
      while (!closed && jobs.length) {
        // La lecture d'abord (la demande la plus récente), les téléchargements ensuite.
        const reading = jobs.filter((candidate) => !candidate.low);
        const job = reading[reading.length - 1] ?? jobs[jobs.length - 1];
        if (job.cancelled || job.offset > job.end) {
          finish(job, { t: 'end', req: job.req });
          continue;
        }
        const stop = Math.min(job.end + 1, job.offset + CHUNK_BYTES);
        let bytes: ArrayBuffer;
        try {
          bytes = await job.file.slice(job.offset, stop).arrayBuffer();
        } catch (error) {
          // Fichier devenu illisible (supprimé, déplacé) : on prévient le spectateur.
          console.error('[P2P] Lecture du fichier impossible', error);
          finish(job, { t: 'error', req: job.req, code: 'not-shared' });
          continue;
        }
        if (closed) break;
        job.offset = stop;
        if (!job.cancelled) channel.send(frame(job.req, bytes));
        await drained();
      }
    } catch (error) {
      console.error('[P2P] Envoi impossible', error);
    } finally {
      pumping = false;
    }
  }

  function handle(request: Request): void {
    if (request.t === 'cancel') {
      const job = jobs.find((candidate) => candidate.req === request.req);
      if (job) job.cancelled = true;
      return;
    }
    const file = fileFor(request.mediaId);
    if (!file) return reply({ t: 'error', req: request.req, code: 'not-shared' });
    if (request.t === 'info') {
      return reply({ t: 'info', req: request.req, size: file.size, mime: file.type || 'application/octet-stream' });
    }
    const range = clampRange(request.start, request.end, file.size);
    if (!range) return reply({ t: 'error', req: request.req, code: 'bad-range' });

    reply({ t: 'begin', req: request.req, start: range.start, end: range.end, total: file.size });
    jobs.push({ req: request.req, file, offset: range.start, end: range.end, cancelled: false, low: request.low === true });
    void pump();
  }

  channel.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    try {
      handle(JSON.parse(event.data) as Request);
    } catch (error) {
      console.error('[P2P] Demande ignorée', error);
    }
  });
}

// --- Côté spectateur ------------------------------------------------------------------

/** Reçoit une plage au fil de l'eau. */
export interface RangeSink {
  begin(info: { start: number; end: number; total: number }): void;
  chunk(bytes: ArrayBuffer): void;
  end(): void;
  error(error: P2pError): void;
}

interface Pending {
  kind: 'info' | 'range';
  /** Demande `info`. */
  resolve?: (value: { size: number; mime: string }) => void;
  reject?: (error: P2pError) => void;
  /** Demande `range`. */
  sink?: RangeSink;
  /** Annulée par le spectateur : ses derniers morceaux sont ignorés. */
  cancelled?: boolean;
}

/** Pose des questions à celui qui partage, sur un canal ouvert. */
export class FileClient {
  private nextReq = 1;
  private readonly pending = new Map<number, Pending>();
  private closed = false;
  /** Dernier signe de vie du canal pendant qu'une demande attend. */
  private lastActivity = 0;
  private watchdog: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly channel: FileChannel,
    private readonly stallMs = STALL_MS,
    /** Appelé une fois, quand le canal est fermé ou jugé coupé. */
    private readonly onDead?: () => void,
  ) {
    channel.addEventListener('message', (event) => this.onMessage(event.data));
    channel.addEventListener('close', () => this.failAll(new P2pError('closed')));
  }

  info(mediaId: string): Promise<{ size: number; mime: string }> {
    return new Promise((resolve, reject) => this.send({ t: 'info', mediaId }, { kind: 'info', resolve, reject }));
  }

  /**
   * Octets [start, end] (fin incluse, `null` : jusqu'à la fin), éventuellement
   * moins si la plage est grande, livrés au fil de l'eau. Renvoie de quoi annuler.
   */
  stream(
    mediaId: string,
    start: number,
    end: number | null,
    sink: RangeSink,
    options: { low?: boolean } = {},
  ): { cancel(): void } {
    const range = { t: 'range', mediaId, start, end: end ?? Number.MAX_SAFE_INTEGER } as const;
    const req = this.send(options.low ? { ...range, low: true } : range, { kind: 'range', sink });
    return {
      cancel: () => {
        const pending = this.pending.get(req);
        if (!pending || pending.cancelled) return;
        pending.cancelled = true;
        if (this.closed) return;
        try {
          this.channel.send(JSON.stringify({ t: 'cancel', req }));
        } catch {
          // canal déjà fermé : rien à annuler
        }
      },
    };
  }

  /** Plage entière d'un coup (même protocole que `stream`). */
  range(mediaId: string, start: number, end: number | null): Promise<{ start: number; end: number; total: number; bytes: Uint8Array }> {
    return new Promise((resolve, reject) => {
      let info = { start: 0, end: 0, total: 0 };
      const parts: ArrayBuffer[] = [];
      this.stream(mediaId, start, end, {
        begin: (value) => (info = value),
        chunk: (bytes) => parts.push(bytes),
        end: () => {
          const bytes = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
          let offset = 0;
          for (const part of parts) {
            bytes.set(new Uint8Array(part), offset);
            offset += part.byteLength;
          }
          resolve({ ...info, bytes });
        },
        error: reject,
      });
    });
  }

  private send(request: RequestBody, pending: Pending): number {
    const req = this.nextReq++;
    if (this.closed) {
      queueMicrotask(() => this.fail(pending, new P2pError('closed')));
      return req;
    }
    if (this.pending.size === 0) this.lastActivity = Date.now();
    this.pending.set(req, pending);
    this.startWatchdog();
    try {
      this.channel.send(JSON.stringify({ ...request, req }));
    } catch {
      this.failAll(new P2pError('closed'));
    }
    return req;
  }

  private onMessage(data: string | ArrayBuffer): void {
    this.lastActivity = Date.now();
    if (typeof data !== 'string') {
      if (data.byteLength < HEADER_BYTES) return;
      const req = new DataView(data).getUint32(0);
      const pending = this.pending.get(req);
      if (pending?.sink && !pending.cancelled) pending.sink.chunk(data.slice(HEADER_BYTES));
      return;
    }
    let reply: Reply;
    try {
      reply = JSON.parse(data) as Reply;
    } catch {
      return;
    }
    const pending = this.pending.get(reply.req);
    if (!pending) return;

    if (reply.t === 'begin') {
      if (!pending.cancelled) pending.sink?.begin({ start: reply.start, end: reply.end, total: reply.total });
      return;
    }
    this.pending.delete(reply.req);
    this.stopWatchdogIfIdle();
    if (pending.cancelled) return;
    if (reply.t === 'error') this.fail(pending, new P2pError(reply.code));
    else if (reply.t === 'info') pending.resolve?.({ size: reply.size, mime: reply.mime });
    else if (reply.t === 'end') pending.sink?.end();
  }

  private fail(pending: Pending, error: P2pError): void {
    if (pending.cancelled) return;
    pending.reject?.(error);
    pending.sink?.error(error);
  }

  private failAll(error: P2pError): void {
    const wasOpen = !this.closed;
    this.closed = true;
    const all = [...this.pending.values()];
    this.pending.clear();
    this.stopWatchdogIfIdle();
    for (const pending of all) this.fail(pending, error);
    if (wasOpen) this.onDead?.();
  }

  /** Plus rien ne vient alors que des demandes attendent : connexion coupée. */
  private startWatchdog(): void {
    if (this.watchdog) return;
    this.watchdog = setInterval(
      () => {
        if (this.pending.size && Date.now() - this.lastActivity > this.stallMs) {
          console.warn('[P2P] Plus aucun octet reçu depuis', this.stallMs, 'ms : connexion jugée coupée');
          this.failAll(new P2pError('closed'));
        }
      },
      Math.min(1000, this.stallMs),
    );
  }

  private stopWatchdogIfIdle(): void {
    if (this.pending.size || !this.watchdog) return;
    clearInterval(this.watchdog);
    this.watchdog = null;
  }
}
