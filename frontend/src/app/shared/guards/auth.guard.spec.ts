import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRouteSnapshot, provideRouter, RouterStateSnapshot, UrlTree } from '@angular/router';
import { firstValueFrom, isObservable, Observable } from 'rxjs';
import { AuthService } from '../services/auth.service';
import { authGuard } from './auth.guard';

describe('authGuard', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  /** Lance le garde pour /profil et attend sa décision. */
  const decide = (answer: () => void) => {
    const result = TestBed.runInInjectionContext(() =>
      authGuard({} as ActivatedRouteSnapshot, { url: '/profil' } as RouterStateSnapshot),
    );
    expect(isObservable(result)).toBe(true);
    const decision = firstValueFrom(result as Observable<boolean | UrlTree>);
    answer();
    return decision;
  };

  it('compte connecté : la page s’ouvre', async () => {
    const decision = await decide(() =>
      http.expectOne('/api/auth/me').flush({
        user: { id: 'u1', username: 'Reese', displayName: 'Reese', avatarColor: 'teal', createdAt: '' },
      }),
    );

    expect(decision).toBe(true);
  });

  it('invité : renvoi vers la connexion, qui ramènera ici', async () => {
    const decision = await decide(() =>
      http.expectOne('/api/auth/me').flush({ message: 'Connexion requise' }, { status: 401, statusText: 'Unauthorized' }),
    );

    expect(decision instanceof UrlTree).toBe(true);
    expect(String(decision)).toBe('/connexion?retour=%2Fprofil');
  });

  it('session déjà vérifiée : décision sans nouvelle requête', async () => {
    const auth = TestBed.inject(AuthService);
    auth.user.set(null);
    auth.checked.set(true);

    const decision = await decide(() => undefined);

    expect(String(decision)).toBe('/connexion?retour=%2Fprofil');
  });
});
