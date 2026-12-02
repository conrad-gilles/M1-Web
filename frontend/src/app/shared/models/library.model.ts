import { Page } from './page.model';

/** Élément de la bibliothèque perso d'un compte (voir API_CONTRACT.md, « Bibliothèque perso »). */
export interface LibraryItem {
  id: string;
  /** upload : fichier envoyé ; local : seulement ses métadonnées (le fichier reste sur l'appareil). */
  source: 'upload' | 'local';
  kind: 'audio' | 'video';
  title: string;
  /** Nom du fichier, ou son chemin dans le dossier choisi (jamais le chemin complet). */
  originalName: string;
  folder: string | null;
  mimeType: string;
  size: number;
  duration: number | null;
  lastModified: number | null;
  createdAt: string;
}

/** Une page de la bibliothèque, avec l'espace utilisé par les fichiers envoyés. */
export interface LibraryPage extends Page<LibraryItem> {
  usedBytes: number;
  quotaBytes: number;
}

/** Fichier local à garder dans la bibliothèque : ses métadonnées seulement. */
export interface LibraryLocalDeclaration {
  title: string;
  duration: number;
  kind: 'audio' | 'video';
  originalName: string;
  mimeType: string;
  size: number;
  lastModified: number;
}
