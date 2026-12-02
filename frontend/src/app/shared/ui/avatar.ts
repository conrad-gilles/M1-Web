import { AvatarColor } from '../models/user.model';

/**
 * Classe de couleur (c1 à c6, voir .avatar dans styles.css) d'un participant,
 * tirée de son identifiant : la même personne garde la même couleur partout
 * (barre du salon, arborescence), chez tout le monde.
 */
export function avatarClass(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `avatar c${(hash % 6) + 1}`;
}

/** Initiale affichée dans la pastille (première lettre du nom, sinon « ? »). */
export function initialOf(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?';
}

/** Couleur choisie pour l'avatar d'un compte → la même palette que les participants (c1 à c6). */
const ACCOUNT_COLOR_INDEX: Record<AvatarColor, number> = { green: 1, purple: 2, blue: 3, pink: 4, orange: 5, teal: 6 };

/** Classe de la pastille d'un compte (en-tête, page « Mon profil »), d'après sa couleur choisie. */
export function accountAvatarClass(color: AvatarColor): string {
  return `avatar c${ACCOUNT_COLOR_INDEX[color] ?? 6}`;
}
