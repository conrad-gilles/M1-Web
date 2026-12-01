import { inject, Injectable, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { map, tap } from 'rxjs';
import { User } from '../models/user.model';

/** Routes des comptes : ni jeton de salon, ni « salon fermé » sur un 401 (voir les intercepteurs). */
export const isAccountRequest = (url: string): boolean => url.startsWith('/api/auth/');

/**
 * Compte facultatif de l'utilisateur. La session est un cookie httpOnly posé
 * par le serveur : le navigateur l'envoie tout seul (même origine) et ce code
 * ne peut ni le lire ni le stocker. On ne garde ici que le compte public.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);

  /** Compte connecté, ou null (invité). */
  readonly user = signal<User | null>(null);
  /** Vrai une fois la session vérifiée auprès du serveur (évite d'afficher « Se connecter » trop tôt). */
  readonly checked = signal(false);

  /** Relit la session (au démarrage) : 401 veut simplement dire « pas connecté ». */
  refresh(): void {
    this.http.get<{ user: User }>('/api/auth/me').subscribe({
      next: ({ user }) => {
        this.user.set(user);
        this.checked.set(true);
      },
      error: (error: HttpErrorResponse) => {
        if (error.status !== 401) console.warn('[Auth] Session impossible à vérifier', error.status);
        this.user.set(null);
        this.checked.set(true);
      },
    });
  }

  register(username: string, password: string) {
    return this.http.post<{ user: User }>('/api/auth/register', { username, password }).pipe(
      map(({ user }) => user),
      tap((user) => this.user.set(user)),
    );
  }

  login(username: string, password: string) {
    return this.http.post<{ user: User }>('/api/auth/login', { username, password }).pipe(
      map(({ user }) => user),
      tap((user) => this.user.set(user)),
    );
  }

  /** Ferme la session de ce navigateur ; le compte local est oublié dès la réponse. */
  logout() {
    return this.http.post<void>('/api/auth/logout', {}).pipe(tap(() => this.user.set(null)));
  }
}
