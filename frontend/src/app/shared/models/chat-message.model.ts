import { Participant } from './participant.model';

/** A room chat message, stamped by the server (author from the room token). */
export interface ChatMessage {
  id: string;
  from: Participant;
  /** Message text, or an image's caption (may be empty then). */
  text: string;
  /** Server time, in ms. */
  at: number;
  /**
   * Image (PNG, JPEG, WebP or GIF, 2 MB at most). `data` is gone once the
   * room's image budget dropped it from the history (`expired`).
   */
  image?: { type: string; size: number; data?: ArrayBuffer; expired?: boolean };
}
