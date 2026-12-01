import { inject } from '@angular/core';
import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';
import { isAccountRequest } from '../services/auth.service';
import { RoomSessionService } from '../services/room-session.service';

/** Réponse 401 du serveur quand c'est la session du compte qui manque (middleware requireUser). */
const ACCOUNT_REQUIRED = 'Connexion requise';

/**
 * Une réponse 401 signifie que le jeton de salon n'est plus accepté : salon
 * fermé par l'hôte, expiré, ou quitté (voir le middleware `roomAuth` dans
 * backend/src/middleware/roomAuth.js). Conserver ce jeton n'a plus de sens :
 * on oublie la session et on revient à l'accueil.
 *
 * Sauf quand le 401 concerne le compte, pas le salon : sur les routes des
 * comptes (un invité n'est pas connecté), ou avec le message « Connexion
 * requise » (session de compte expirée, par exemple dans la bibliothèque).
 */
export const roomClosedInterceptor: HttpInterceptorFn = (request, next) => {
  const session = inject(RoomSessionService);
  const router = inject(Router);

  return next(request).pipe(
    catchError((error: unknown) => {
      if (
        error instanceof HttpErrorResponse &&
        error.status === 401 &&
        session.session() &&
        !isAccountRequest(request.url) &&
        error.error?.message !== ACCOUNT_REQUIRED
      ) {
        console.warn('[room] Salon fermé ou jeton refusé, retour à l’accueil');
        session.close();
        void router.navigate(['/'], { queryParams: { closed: 1 } });
      }
      return throwError(() => error);
    }),
  );
};
