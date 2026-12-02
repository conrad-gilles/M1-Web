import { Component, computed, inject } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { TranslationKey } from '../../shared/i18n/translations';
import { IconComponent } from '../../shared/icons/icon';
import { HeaderSlotService } from '../../shared/layout/header-slot.service';
import { AuthService } from '../../shared/services/auth.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { ThemeService } from '../../shared/theme/theme.service';
import { accountAvatarClass, initialOf } from '../../shared/ui/avatar';

/** Pages réservées aux comptes : après la déconnexion, on revient à l'accueil. */
const ACCOUNT_ONLY = ['/library', '/profile'];

@Component({
  selector: 'app-root',
  imports: [NgTemplateOutlet, RouterLink, RouterOutlet, IconComponent],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class AppComponent {
  readonly session = inject(RoomSessionService).session;
  readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly language = this.i18n.language;
  readonly theme = inject(ThemeService);
  /** Compte facultatif : « Se connecter », ou le menu du compte. */
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  /** Dans un salon : la barre du salon à la place du nom du site. */
  readonly slot = inject(HeaderSlotService);
  readonly initialOf = initialOf;
  readonly avatarClass = accountAvatarClass;
  /** Nom de la couleur d'accent, pour l'infobulle du bouton palette. */
  readonly accentName = computed(() => `accent.${this.theme.accent()}` as TranslationKey);

  constructor() {
    this.slot.hasOutlet.set(true);
    this.auth.refresh(); // la session (cookie) est-elle encore valide ?
  }

  /** Page où revenir après la connexion : celle où l'on est (sauf l'accueil et la page de connexion). */
  returnTo(): Record<string, string> {
    const url = this.router.url;
    return url === '/' || url.startsWith('/account') ? {} : { retour: url };
  }

  signOut(): void {
    this.auth.logout().subscribe({
      next: () => {
        if (ACCOUNT_ONLY.some((path) => this.router.url.startsWith(path))) void this.router.navigate(['/']);
      },
      error: (error: unknown) => console.error('[App] Déconnexion impossible', error),
    });
  }
}
