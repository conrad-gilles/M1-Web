import { Injectable, TemplateRef, signal } from '@angular/core';

/**
 * Contenu de l'en-tête de l'application fourni par une page. Dans un salon,
 * la barre du salon (code, actions, participants) prend la place du nom du
 * site et du slogan : on sait déjà sur quel site on est.
 */
@Injectable({ providedIn: 'root' })
export class HeaderSlotService {
  /** Gabarit affiché dans l'en-tête à la place du nom du site (null : le nom du site). */
  readonly content = signal<TemplateRef<unknown> | null>(null);
  /** L'en-tête de l'application est là pour l'afficher (sinon la page l'affiche elle-même). */
  readonly hasOutlet = signal(false);
}
