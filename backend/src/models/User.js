import mongoose from "mongoose";
import { MAX_NAME_LENGTH } from "../config.js";

/** Couleurs proposées pour l'avatar (une initiale sur un rond de cette couleur). */
export const AVATAR_COLORS = ["teal", "blue", "purple", "pink", "orange", "green"];

/*
 * Compte utilisateur, facultatif : sans compte, on crée et rejoint toujours un
 * salon avec un code. Collection « accounts » : l'ancienne collection « users »
 * des TP n'est ni relue ni modifiée.
 */
const schema = new mongoose.Schema(
  {
    // Pseudo tel que choisi (« Reese »), affiché à l'utilisateur.
    username: { type: String, required: true, trim: true },
    // Le même en minuscules : c'est lui qui est unique, pour que « Reese » et
    // « reese » ne puissent pas être deux comptes différents.
    usernameLower: { type: String, required: true, unique: true },
    // Empreinte bcrypt du mot de passe ; jamais le mot de passe lui-même, et
    // jamais renvoyée par une requête sans le demander explicitement.
    passwordHash: { type: String, required: true, select: false },
    // Nom affiché dans les salons ; le pseudo si l'utilisateur n'en choisit pas.
    displayName: { type: String, default: "", trim: true, maxlength: MAX_NAME_LENGTH },
    avatarColor: { type: String, enum: AVATAR_COLORS, default: "teal" },
    // Augmente quand toutes les sessions doivent être fermées (nouveau mot de
    // passe) : un jeton qui porte une version plus ancienne est refusé.
    tokenVersion: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);

/** Données du compte renvoyées au navigateur (jamais l'empreinte du mot de passe). */
schema.methods.toPublic = function () {
  return {
    id: this.id,
    username: this.username,
    displayName: this.displayName || this.username,
    avatarColor: this.avatarColor,
    createdAt: this.createdAt,
  };
};

export const User = mongoose.model("User", schema, "accounts");
