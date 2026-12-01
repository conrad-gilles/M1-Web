/** Someone present in a room, identified by a display name. */
export interface Participant {
  id: string;
  name: string;
  /** Entré dans le salon avec un compte (vérifié par le serveur) : badge ✓. */
  account?: boolean;
}
