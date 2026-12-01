import { Component, inject } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { User } from '../../shared/models/user.model';
import { AuthService } from '../../shared/services/auth.service';
import { HeaderSlotService } from '../../shared/layout/header-slot.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { ThemeService } from '../../shared/theme/theme.service';

@Component({
  selector: 'app-root',
  imports: [NgTemplateOutlet, RouterLink, RouterOutlet],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class AppComponent {
  readonly session = inject(RoomSessionService).session;
  readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly language = this.i18n.language;
  readonly theme = inject(ThemeService);
  /** Dans un salon : la barre du salon à la place du nom du site. */
  readonly slot = inject(HeaderSlotService);
  /** Compte facultatif : « Se connecter », ou l'avatar et le nom du compte. */
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  constructor() {
    this.slot.hasOutlet.set(true);
    this.auth.refresh(); // la session (cookie) est-elle encore valide ?
  }

  /** Page où revenir après la connexion : celle où l'on est (sauf les pages de compte). */
  returnTo(): Record<string, string> {
    const url = this.router.url;
    return url === '/' || url.startsWith('/connexion') || url.startsWith('/inscription') ? {} : { retour: url };
  }

  /** Initiale du nom affiché, pour l'avatar (un emoji compte pour un caractère). */
  initial(user: User): string {
    return ([...user.displayName.trim()][0] ?? '?').toUpperCase();
  }

  logout(): void {
    this.auth.logout().subscribe({
      error: (error: unknown) => console.error('[App] Déconnexion impossible', error),
    });
  }
}
