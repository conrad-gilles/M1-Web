import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { LibraryItem, LibraryLocalDeclaration, LibraryPage } from '../models/library.model';
import { Media } from '../models/media.model';

/**
 * Bibliothèque perso du compte connecté (/api/library). La session du compte
 * est le cookie httpOnly : rien à ajouter. L'ajout à un salon utilise en plus
 * le jeton du salon, ajouté par roomTokenInterceptor.
 */
@Injectable({ providedIn: 'root' })
export class LibraryService {
  private readonly http = inject(HttpClient);

  /** Une page de la bibliothèque ; `source` : seulement les fichiers envoyés, ou seulement les locaux. */
  list(page = 1, limit = 10, query = '', source?: LibraryItem['source']) {
    const params: Record<string, string | number> = { page, limit };
    if (query.trim()) params['q'] = query.trim();
    if (source) params['source'] = source;
    return this.http.get<LibraryPage>('/api/library', { params });
  }

  /** Envoi d'un fichier, avec la progression (observe: 'events'). */
  upload(file: File, title: string) {
    const body = new FormData();
    body.append('file', file);
    body.append('title', title);
    return this.http.post<LibraryItem>('/api/library', body, { reportProgress: true, observe: 'events' });
  }

  /** Fichier local : seulement ses métadonnées, le fichier reste sur l'appareil. */
  declareLocal(declaration: LibraryLocalDeclaration) {
    return this.http.post<LibraryItem>('/api/library/local', declaration);
  }

  /** Nouveau titre (les copies déjà ajoutées aux salons gardent le leur). */
  rename(id: string, title: string) {
    return this.http.patch<LibraryItem>(`/api/library/${id}`, { title });
  }

  /** Supprime l'élément, son fichier et ses copies dans tous les salons. */
  remove(id: string) {
    return this.http.delete<void>(`/api/library/${id}`, { body: {} });
  }

  /** Ajoute l'élément au salon en cours, sans renvoyer le fichier. */
  addToRoom(id: string) {
    return this.http.post<Media>(`/api/library/${id}/add-to-room`, {});
  }
}
