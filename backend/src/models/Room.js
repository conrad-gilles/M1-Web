import mongoose from "mongoose";
import { MAX_NAME_LENGTH, ROOM_TTL_MS } from "../config.js";

/*
 * Connaître le code d'un salon suffit pour le rejoindre, avec ou sans compte.
 * Les médias appartiennent au salon (Media.roomId), pas à une personne.
 */
const participantSchema = new mongoose.Schema(
  {
    // Identifiant aléatoire généré par le serveur, repris dans le jeton de salon.
    id: { type: String, required: true },
    name: { type: String, required: true, trim: true, maxlength: MAX_NAME_LENGTH },
    joinedAt: { type: Date, default: Date.now },
    // Compte avec lequel ce participant est entré (cookie vérifié par le
    // serveur), ou null pour un invité. Jamais renvoyé : les autres voient
    // seulement qu'il a un compte (`account`, le badge ✓).
    userId: { type: String, default: null },
  },
  { _id: false },
);

const schema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true },
    // Seule l'empreinte du jeton d'hôte est conservée, comme pour un mot de passe.
    hostTokenHash: { type: String, required: true, select: false },
    participants: { type: [participantSchema], default: [] },
    // Sert à faire expirer les salons inactifs (voir services/roomService.js).
    lastActivityAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);

/** Données du salon visibles par ses participants. */
schema.methods.toPublic = function () {
  return {
    code: this.code,
    participants: this.participants.map(publicParticipant),
    expiresAt: new Date(this.lastActivityAt.getTime() + ROOM_TTL_MS).toISOString(),
  };
};

/** Participant tel que les autres le voient : nom et badge « a un compte ». */
export function publicParticipant({ id, name, userId }) {
  return { id, name, account: Boolean(userId) };
}

export const Room = mongoose.model("Room", schema);
