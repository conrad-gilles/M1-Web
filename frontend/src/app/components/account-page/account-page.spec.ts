import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { FormControl } from '@angular/forms';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { User } from '../../shared/models/user.model';
import { AuthService } from '../../shared/services/auth.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { passwordRules } from '../../shared/validation/account-rules';
import { AccountPageComponent, safeReturnUrl } from './account-page';

const ALEX: User = { id: 'u1', username: 'alex', displayName: 'Alex', avatarColor: 'teal', createdAt: '' };

describe('AccountPageComponent', () => {
  let fixture: ComponentFixture<AccountPageComponent>;
  let http: HttpTestingController;
  let navigate: ReturnType<typeof vi.spyOn>;
  let navigateByUrl: ReturnType<typeof vi.spyOn>;

  const root = () => fixture.nativeElement as HTMLElement;
  const input = (autocomplete: string) => root().querySelector<HTMLInputElement>(`input[autocomplete="${autocomplete}"]`)!;
  const confirmInput = () => root().querySelector<HTMLInputElement>('input[formcontrolname="confirm"]')!;
  const alerts = () => Array.from(root().querySelectorAll('[role="alert"]')).map((alert) => alert.textContent?.trim());
  const type = (element: HTMLInputElement, value: string) => {
    element.value = value;
    element.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const submit = () => {
    root().querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    fixture.detectChanges();
  };
  const toCreate = () => {
    root().querySelectorAll<HTMLButtonElement>('[role="tab"]')[1].click();
    fixture.detectChanges();
  };

  /** Paramètre `?retour=` de la page, lu à sa création. */
  let retourParam: string | null = null;

  const create = (retour: string | null = null) => {
    retourParam = retour;
    fixture = TestBed.createComponent(AccountPageComponent);
    http = TestBed.inject(HttpTestingController);
    const router = TestBed.inject(Router);
    navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    fixture.detectChanges();
  };

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              get queryParamMap() {
                return convertToParamMap(retourParam ? { retour: retourParam } : {});
              },
            },
          },
        },
      ],
    });
  });
  afterEach(() => {
    http.verify();
    localStorage.clear();
  });

  it('facultatif : retour à l’accueil, connexion par défaut, mot de passe masqué puis affiché', () => {
    create();

    expect(root().querySelector('.pill')?.textContent).toContain('Facultatif');
    expect(root().querySelector('.back')?.textContent).toContain('Accueil');
    expect(root().querySelector('[aria-selected="true"]')?.textContent).toContain('Se connecter');
    expect(root().textContent).toContain('Sans compte, tout fonctionne comme avant');
    expect(confirmInput()).toBeNull(); // pas de confirmation à la connexion

    const password = input('current-password');
    expect(password.type).toBe('password');
    const eye = root().querySelector<HTMLButtonElement>('button.eye')!;
    expect(eye.getAttribute('aria-label')).toBe('Afficher le mot de passe');
    eye.click();
    fixture.detectChanges();
    expect(password.type).toBe('text');
    expect(eye.getAttribute('aria-pressed')).toBe('true');
  });

  it('champs vides : rien n’est envoyé, chaque champ dit qu’il est requis', () => {
    create();
    submit();

    expect(alerts()).toEqual(['Champ requis.', 'Champ requis.']);
    http.expectNone('/api/auth/login');
  });

  it('connexion réussie : pseudo sans espaces autour, puis retour au salon en cours', () => {
    TestBed.inject(RoomSessionService).open({
      room: { code: 'K7P2QX', participants: [], expiresAt: '2026-12-02T10:00:00.000Z' },
      participant: { id: 'p1', name: 'Alex' },
      token: 'jeton',
    });
    create();
    expect(root().querySelector('.back')?.textContent).toContain('Retour au salon K7P2QX');

    type(input('username'), '  alex ');
    type(input('current-password'), 'secret');
    submit();
    const request = http.expectOne({ method: 'POST', url: '/api/auth/login' });
    expect(request.request.body).toEqual({ username: 'alex', password: 'secret' });
    request.flush({ user: ALEX });

    expect(TestBed.inject(AuthService).user()).toEqual(ALEX);
    expect(navigate).toHaveBeenCalledWith(['/rooms', 'K7P2QX']);
  });

  it('?retour= : après la connexion, retour à la page demandée', () => {
    create('/library');
    type(input('username'), 'alex');
    type(input('current-password'), 'secret');
    submit();
    http.expectOne('/api/auth/login').flush({ user: ALEX });

    expect(navigateByUrl).toHaveBeenCalledWith('/library');
  });

  it('connexion refusée : message du serveur (traduit en anglais), mot de passe effacé', () => {
    create();
    type(input('username'), 'alex');
    type(input('current-password'), 'faux');
    submit();
    http
      .expectOne('/api/auth/login')
      .flush({ message: 'Pseudo ou mot de passe incorrect' }, { status: 401, statusText: 'Unauthorized' });
    TestBed.inject(I18nService).use('en');
    fixture.detectChanges();

    expect(root().querySelector('.message.error')?.textContent?.trim()).toBe('Wrong username or password');
    expect(input('current-password').value).toBe('');
    expect(TestBed.inject(AuthService).user()).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('serveur injoignable : message de secours', () => {
    create();
    type(input('username'), 'alex');
    type(input('current-password'), 'secret');
    submit();
    http.expectOne('/api/auth/login').flush(null, { status: 0, statusText: 'Unknown Error' });
    fixture.detectChanges();

    expect(root().querySelector('.message.error')?.textContent?.trim()).toBe('Connexion impossible.');
  });

  it('déjà connecté : pas de formulaire, un lien vers la médiathèque', () => {
    TestBed.inject(AuthService).user.set(ALEX);
    create();

    expect(root().querySelector('form')).toBeNull();
    expect(root().textContent).toContain('Vous êtes connecté en tant que Alex.');
    expect(root().querySelector('a.btn-link')?.getAttribute('href')).toBe('/library');
  });

  describe('création', () => {
    it('règles affichées, confirmation, et pas d’e-mail (avertissement)', () => {
      create();
      toCreate();

      expect(root().textContent).toContain('Aucune adresse e-mail demandée');
      expect(root().querySelector('#account-username-help')?.textContent).toContain('3 à 20 caractères');
      expect(input('username').getAttribute('aria-describedby')).toBe('account-username-help');
      expect(root().querySelector('#account-password-help')?.textContent).toContain('8 caractères au moins');
      expect(confirmInput()).not.toBeNull();
    });

    it('pseudo et mot de passe hors règles : refusés avant tout envoi', () => {
      create();
      toCreate();
      type(input('username'), 'a b');
      type(input('new-password'), 'court');
      type(confirmInput(), 'court');
      submit();

      expect(alerts()).toContain('Pseudo invalide : 3 à 20 caractères, lettres sans accent, chiffres, _ ou -.');
      expect(alerts()).toContain('Mot de passe invalide : 8 caractères au moins (72 octets au plus).');
      http.expectNone('/api/auth/register');
    });

    it('les deux mots de passe doivent être identiques', () => {
      create();
      toCreate();
      type(input('username'), 'alex');
      type(input('new-password'), 'motdepasse');
      type(confirmInput(), 'autrechose');
      submit();

      expect(alerts()).toContain('Les deux mots de passe sont différents.');
      http.expectNone('/api/auth/register');
    });

    it('création réussie : seulement pseudo et mot de passe envoyés, puis retour', () => {
      create();
      toCreate();
      type(input('username'), 'alex');
      type(input('new-password'), 'motdepasse');
      type(confirmInput(), 'motdepasse');
      submit();
      expect(root().querySelector('button[type="submit"]')?.textContent?.trim()).toBe('Création…');

      const request = http.expectOne({ method: 'POST', url: '/api/auth/register' });
      expect(request.request.body).toEqual({ username: 'alex', password: 'motdepasse' });
      request.flush({ user: ALEX });
      expect(navigate).toHaveBeenCalledWith(['/']);
    });

    it('pseudo déjà pris : message du serveur, la saisie du pseudo est gardée', () => {
      create();
      toCreate();
      type(input('username'), 'alex');
      type(input('new-password'), 'motdepasse');
      type(confirmInput(), 'motdepasse');
      submit();
      http.expectOne('/api/auth/register').flush({ message: 'Ce pseudo est déjà pris' }, { status: 409, statusText: 'Conflict' });
      fixture.detectChanges();

      expect(root().querySelector('.message.error')?.textContent?.trim()).toBe('Ce pseudo est déjà pris');
      expect(input('username').value).toBe('alex');
      expect(input('new-password').value).toBe('');
    });

    it('un double clic n’envoie qu’une seule création', () => {
      create();
      toCreate();
      type(input('username'), 'alex');
      type(input('new-password'), 'motdepasse');
      type(confirmInput(), 'motdepasse');
      submit();
      fixture.componentInstance.submit();

      http.expectOne('/api/auth/register').flush({ user: ALEX });
    });
  });
});

describe('règles de la page de compte', () => {
  it('mot de passe : 8 caractères (un emoji compte pour un), 72 octets au plus', () => {
    const check = (value: string) => passwordRules(new FormControl(value));

    expect(check('')).toBeNull(); // « requis » est signalé à part
    expect(check('1234567')).toEqual({ password: true });
    expect(check('12345678')).toBeNull();
    expect(check('🎬🎬🎬🎬🎬🎬🎬🎬')).toBeNull(); // 8 caractères, 32 octets
    expect(check('a'.repeat(72))).toBeNull();
    expect(check('a'.repeat(73))).toEqual({ password: true });
    expect(check('é'.repeat(37))).toEqual({ password: true }); // 74 octets
  });

  it('adresse de retour : seulement un chemin de ce site (pas de redirection ouverte)', () => {
    expect(safeReturnUrl('/rooms/K7P2QX')).toBe('/rooms/K7P2QX');
    expect(safeReturnUrl(null)).toBeNull();
    expect(safeReturnUrl('')).toBeNull();
    expect(safeReturnUrl('https://piege.example')).toBeNull();
    expect(safeReturnUrl('//piege.example')).toBeNull();
    expect(safeReturnUrl('/\\piege.example')).toBeNull();
    expect(safeReturnUrl('javascript:alert(1)')).toBeNull();
    expect(safeReturnUrl('/account?retour=/')).toBeNull(); // pas de boucle vers la page de compte
  });
});
