import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { map } from 'rxjs';
import { AuthService } from '../services/auth.service';

/**
 * Pages réservées aux comptes (/library, /profile). Sans session, on renvoie vers la
 * connexion, qui ramènera ici ensuite (?retour=). La session est d'abord
 * vérifiée auprès du serveur : un lien direct ne renvoie pas trop tôt.
 */
export const authGuard: CanActivateFn = (_route, state) => {
  const router = inject(Router);
  return inject(AuthService)
    .whenChecked()
    .pipe(map((user) => (user ? true : router.createUrlTree(['/account'], { queryParams: { retour: state.url } }))));
};
