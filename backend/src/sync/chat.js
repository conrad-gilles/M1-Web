import crypto from "node:crypto";

/** Longueur maximale d'un message, après suppression des espaces autour. */
export const MAX_CHAT_LENGTH = 500;
/** Messages gardés par salon, pour les arrivants tardifs. */
export const CHAT_HISTORY = 200;
/** Anti-spam : au plus RATE_COUNT messages par participant en RATE_WINDOW_MS. */
const RATE_COUNT = 5;
const RATE_WINDOW_MS = 5000;

export const CHAT_INVALID = `Message vide ou trop long (${MAX_CHAT_LENGTH} caractères maximum)`;
export const CHAT_TOO_FAST = "Trop de messages, patientez un instant";

/** Image : 2 Mo au plus (le navigateur réduit les photos avant l'envoi ; un GIF animé ne l'est pas). */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
/**
 * Images gardées en mémoire par salon (pour les arrivants tardifs) : au-delà,
 * les plus anciennes sont retirées de l'historique (le message reste, marqué
 * « expirée »). Garde la mémoire du serveur gratuit sous contrôle.
 */
export const IMAGE_BUDGET_BYTES = 10 * 1024 * 1024;
export const CHAT_IMAGE_INVALID = "Image refusée : PNG, JPEG, WebP ou GIF de 2 Mo au plus";

/** Type d'une image d'après ses premiers octets (jamais d'après ce qu'annonce le client). */
export function imageType(bytes) {
  const starts = (...values) => values.every((value, index) => bytes[index] === value);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes.length > 12 && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** Données binaires reçues par Socket.IO (Buffer côté Node), ou null. */
function asBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

/**
 * Discussion d'un salon, en mémoire comme l'état de lecture : elle convient
 * à une seule instance de serveur et se vide au redémarrage. L'auteur vient
 * toujours du jeton vérifié (jamais du message), le texte est gardé tel quel
 * et affiché comme du texte par le client (jamais comme du HTML).
 */
export class RoomChat {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.messages = [];
    this.recent = new Map(); // participantId -> horodatages des derniers messages
  }

  /** Renvoie `{ ok: true, message }` ou `{ ok: false, message: <erreur> }`. */
  post(participant, text) {
    const clean = typeof text === "string" ? text.trim() : "";
    if (!clean || clean.length > MAX_CHAT_LENGTH) return { ok: false, message: CHAT_INVALID };
    return this.#add(participant, { text: clean });
  }

  /**
   * Image (PNG, JPEG, WebP ou GIF, 2 Mo au plus), avec une légende facultative.
   * Le type vient des octets de l'image ; elle est relayée telle quelle.
   */
  postImage(participant, data, caption = "") {
    const bytes = asBuffer(data);
    const type = bytes && bytes.length > 0 && bytes.length <= MAX_IMAGE_BYTES ? imageType(bytes) : null;
    const text = typeof caption === "string" ? caption.trim() : "";
    if (!type || text.length > MAX_CHAT_LENGTH) return { ok: false, message: CHAT_IMAGE_INVALID };
    return this.#add(participant, { text, image: { type, size: bytes.length, data: bytes } });
  }

  /** Anti-spam commun aux textes et aux images, puis ajout à l'historique. */
  #add(participant, content) {
    const at = this.now();
    const recent = (this.recent.get(participant.id) ?? []).filter((time) => at - time < RATE_WINDOW_MS);
    if (recent.length >= RATE_COUNT) return { ok: false, message: CHAT_TOO_FAST };
    recent.push(at);
    this.recent.set(participant.id, recent);

    const message = { id: crypto.randomUUID(), from: { id: participant.id, name: participant.name }, at, ...content };
    this.messages.push(message);
    if (this.messages.length > CHAT_HISTORY) this.messages.shift();
    this.#keepImagesUnderBudget();
    return { ok: true, message };
  }

  /** Retire les plus anciennes images de l'historique au-delà du budget du salon. */
  #keepImagesUnderBudget() {
    let total = this.messages.reduce((sum, message) => sum + (message.image?.data ? message.image.size : 0), 0);
    for (const message of this.messages) {
      if (total <= IMAGE_BUDGET_BYTES) break;
      if (!message.image?.data) continue;
      total -= message.image.size;
      message.image = { type: message.image.type, size: message.image.size, expired: true };
    }
  }

  history() {
    return [...this.messages];
  }
}
