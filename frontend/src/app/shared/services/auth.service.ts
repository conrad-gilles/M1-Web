import { inject, Injectable, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { filter, map, Observable, take, tap } from 'rxjs';
import { AvatarColor, User } from '../models/user.model';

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
  private readonly checked$ = toObservable(this.checked);
  private checking = false;

  /** Relit la session (au démarrage) : 401 veut simplement dire « pas connecté ». */
  refresh(): void {
    this.checking = true;
    this.http.get<{ user: User }>('/api/auth/me').subscribe({
      next: ({ user }) => {
        this.checking = false;
        this.user.set(user);
        this.checked.set(true);
      },
      error: (error: HttpErrorResponse) => {
        if (error.status !== 401) console.warn('[Auth] Session impossible à vérifier', error.status);
        this.checking = false;
        this.user.set(null);
        this.checked.set(true);
      },
    });
  }

  /**
   * Le compte une fois la session vérifiée (null : invité). Utilisé par le
   * garde des pages réservées : sur un lien direct vers /profil, il attend la
   * réponse du serveur au lieu de renvoyer trop tôt vers la connexion.
   */
  whenChecked(): Observable<User | null> {
    if (!this.checked() && !this.checking) this.refresh();
    return this.checked$.pipe(
      filter(Boolean),
      take(1),
      map(() => this.user()),
    );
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

  /** Profil : nom affiché (vide = le pseudo) et couleur de l'avatar. */
  updateProfile(changes: { displayName?: string; avatarColor?: AvatarColor }) {
    return this.http.patch<{ user: User }>('/api/auth/me', changes).pipe(
      map(({ user }) => user),
      tap((user) => this.user.set(user)),
    );
  }

  /** Nouveau mot de passe ; le serveur ferme les autres sessions et renouvelle celle-ci. */
  changePassword(current: string, next: string) {
    return this.http.post<{ user: User }>('/api/auth/password', { current, next }).pipe(
      map(({ user }) => user),
      tap((user) => this.user.set(user)),
    );
  }

  /** Supprime le compte (définitif), avec le mot de passe en confirmation. */
  deleteAccount(password: string) {
    return this.http.delete<void>('/api/auth/me', { body: { password } }).pipe(tap(() => this.user.set(null)));
  }

  /** Ferme la session de ce navigateur ; le compte local est oublié dès la réponse. */
  logout() {
    return this.http.post<void>('/api/auth/logout', {}).pipe(tap(() => this.user.set(null)));
  }
}
