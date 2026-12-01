import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { User } from '../models/user.model';
import { AuthService, isAccountRequest } from './auth.service';

const REESE: User = {
  id: 'u1',
  username: 'Reese',
  displayName: 'Reese',
  avatarColor: 'teal',
  createdAt: '2026-12-01T10:00:00.000Z',
};

describe('AuthService', () => {
  let service: AuthService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(AuthService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('au départ : personne de connecté, session pas encore vérifiée', () => {
    expect(service.user()).toBeNull();
    expect(service.checked()).toBe(false);
  });

  it('refresh : une session valide donne le compte', () => {
    service.refresh();
    http.expectOne({ method: 'GET', url: '/api/auth/me' }).flush({ user: REESE });

    expect(service.user()).toEqual(REESE);
    expect(service.checked()).toBe(true);
  });

  it('refresh : 401 veut dire invité, sans message d’alerte', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    service.refresh();
    http.expectOne('/api/auth/me').flush({ message: 'Connexion requise' }, { status: 401, statusText: 'Unauthorized' });

    expect(service.user()).toBeNull();
    expect(service.checked()).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('refresh : serveur injoignable, invité aussi, mais signalé dans la console', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    service.refresh();
    http.expectOne('/api/auth/me').flush(null, { status: 503, statusText: 'Unavailable' });

    expect(service.user()).toBeNull();
    expect(service.checked()).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  it('inscription : envoie pseudo et mot de passe, puis garde le compte', () => {
    let created: User | undefined;
    service.register('Reese', 'mot-de-passe-solide').subscribe((user) => (created = user));

    const request = http.expectOne({ method: 'POST', url: '/api/auth/register' });
    expect(request.request.body).toEqual({ username: 'Reese', password: 'mot-de-passe-solide' });
    request.flush({ user: REESE });

    expect(created).toEqual(REESE);
    expect(service.user()).toEqual(REESE);
  });

  it('connexion réussie : garde le compte ; ratée : reste invité et laisse passer l’erreur', () => {
    let status = 0;
    service.login('Reese', 'faux').subscribe({ error: (error) => (status = error.status) });
    http
      .expectOne({ method: 'POST', url: '/api/auth/login' })
      .flush({ message: 'Pseudo ou mot de passe incorrect' }, { status: 401, statusText: 'Unauthorized' });
    expect(status).toBe(401);
    expect(service.user()).toBeNull();

    service.login('Reese', 'mot-de-passe-solide').subscribe();
    http.expectOne('/api/auth/login').flush({ user: REESE });
    expect(service.user()).toEqual(REESE);
  });

  it('déconnexion : envoie un corps JSON (exigé par le serveur) et oublie le compte', () => {
    service.user.set(REESE);

    service.logout().subscribe();
    const request = http.expectOne({ method: 'POST', url: '/api/auth/logout' });
    expect(request.request.body).toEqual({});
    request.flush(null, { status: 204, statusText: 'No Content' });

    expect(service.user()).toBeNull();
  });

  it('le mot de passe n’est jamais gardé, ni dans le service ni dans le navigateur', () => {
    localStorage.clear();
    sessionStorage.clear();
    service.login('Reese', 'mot-de-passe-solide').subscribe();
    http.expectOne('/api/auth/login').flush({ user: REESE });

    expect(JSON.stringify(service.user())).not.toContain('mot-de-passe-solide');
    for (const storage of [localStorage, sessionStorage]) {
      for (let i = 0; i < storage.length; i += 1) {
        expect(storage.getItem(storage.key(i)!)).not.toContain('mot-de-passe-solide');
      }
    }
  });

  it('isAccountRequest : seulement les routes /api/auth/', () => {
    expect(isAccountRequest('/api/auth/me')).toBe(true);
    expect(isAccountRequest('/api/auth/login')).toBe(true);
    expect(isAccountRequest('/api/rooms/current')).toBe(false);
    expect(isAccountRequest('/api/authors')).toBe(false);
  });
});
