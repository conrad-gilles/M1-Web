/** Couleurs proposées pour l'avatar (identiques au backend, backend/src/models/User.js). */
export const AVATAR_COLORS = ['teal', 'blue', 'purple', 'pink', 'orange', 'green'] as const;
export type AvatarColor = (typeof AVATAR_COLORS)[number];

/** Compte facultatif, tel que renvoyé par /api/auth (jamais de mot de passe). */
export interface User {
  id: string;
  username: string;
  /** Nom affiché ; le pseudo tant que l'utilisateur n'en a pas choisi d'autre. */
  displayName: string;
  avatarColor: AvatarColor;
  createdAt: string;
}
