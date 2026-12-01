import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { FormControl } from '@angular/forms';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { User } from '../../shared/models/user.model';
import { AuthService } from '../../shared/services/auth.service';
import { passwordRules } from '../../shared/validation/account-rules';
import { AuthMode, AuthPageComponent, safeReturnUrl } from './auth-page';

const REESE: User = {
  id: 'u1',
  username: 'Reese',
  displayName: 'Reese',
  avatarColor: 'teal',
  createdAt: '2026-12-01T10:00:00.000Z',
};

describe('AuthPageComponent', () => {
  let fixture: ComponentFixture<AuthPageComponent>;
  let http: HttpTestingController;
  let navigate: ReturnType<typeof vi.spyOn>;

  const page = () => fixture.nativeElement as HTMLElement;
  const input = (name: string) => page().querySelector<HTMLInputElement>(`input[formcontrolname="${name}"]`)!;
  const type = (name: string, value: string) => {
    const field = input(name);
    field.value = value;
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
  };
  const submit = () => {
    page().querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    fixture.detectChanges();
  };
  const errors = () => Array.from(page().querySelectorAll('[role=alert]')).map((e) => e.textContent?.trim());

  /** Ouvre la page dans un mode, avec un éventuel ?retour=… */
  const create = (mode: AuthMode, retour?: string) => {
    localStorage.clear(); // langue choisie par un test précédent
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { data: { mode }, queryParamMap: convertToParamMap(retour ? { retour } : {}) } },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    fixture = TestBed.createComponent(AuthPageComponent);
    fixture.detectChanges();
  };

  afterEach(() => {
    http.verify();
    localStorage.clear();
  });

  describe('connexion', () => {
    beforeEach(() => create('login'));

    it('affiche le titre, rappelle que le compte est facultatif, sans champ de confirmation', () => {
      expect(page().querySelector('h1')?.textContent).toBe('Connexion');
      expect(page().textContent).toContain('Un compte est facultatif');
      expect(input('confirm')).toBeNull();
      expect(input('password').type).toBe('password');
      expect(input('password').getAttribute('autocomplete')).toBe('current-password');
      expect(page().querySelector('.switch a')?.getAttribute('href')).toBe('/inscription');
    });

    it('champs vides : rien n’est envoyé, chaque champ dit qu’il est requis', () => {
      submit();

      expect(errors()).toEqual(['Champ requis.', 'Champ requis.']);
      // http.verify() (afterEach) garantit qu'aucune requête n'est partie.
    });

    it('connexion réussie : pseudo sans espaces autour, puis retour à l’accueil', () => {
      type('username', '  Reese ');
      type('password', 'mot-de-passe-solide');
      submit();

      const request = http.expectOne({ method: 'POST', url: '/api/auth/login' });
      expect(request.request.body).toEqual({ username: 'Reese', password: 'mot-de-passe-solide' });
      expect(page().querySelector('button[type=submit]')?.textContent?.trim()).toBe('Connexion…');
      request.flush({ user: REESE });

      expect(TestBed.inject(AuthService).user()).toEqual(REESE);
      expect(navigate).toHaveBeenCalledWith('/');
    });

    it('connexion refusée : message du serveur (traduit en anglais), mot de passe effacé', () => {
      type('username', 'Reese');
      type('password', 'pas-le-bon');
      submit();
      http
        .expectOne('/api/auth/login')
        .flush({ message: 'Pseudo ou mot de passe incorrect' }, { status: 401, statusText: 'Unauthorized' });
      fixture.detectChanges();

      expect(page().querySelector('.message.error')?.textContent?.trim()).toBe('Pseudo ou mot de passe incorrect');
      expect(input('password').value).toBe('');
      expect(input('username').value).toBe('Reese');
      expect(navigate).not.toHaveBeenCalled();

      TestBed.inject(I18nService).use('en');
      fixture.detectChanges();
      expect(page().querySelector('.message.error')?.textContent?.trim()).toBe('Wrong username or password');
    });

    it('serveur injoignable : message de secours', () => {
      type('username', 'Reese');
      type('password', 'mot-de-passe-solide');
      submit();
      http.expectOne('/api/auth/login').flush(null, { status: 0, statusText: 'Unknown Error' });
      fixture.detectChanges();

      expect(page().querySelector('.message.error')?.textContent?.trim()).toBe('Connexion impossible.');
    });

    it('déjà connecté : pas de formulaire, un lien vers l’accueil', () => {
      TestBed.inject(AuthService).user.set(REESE);
      fixture.detectChanges();

      expect(page().querySelector('form')).toBeNull();
      expect(page().textContent).toContain('Vous êtes connecté en tant que Reese.');
    });

    it('« Afficher le mot de passe » change le type du champ', () => {
      const box = page().querySelector<HTMLInputElement>('input[type=checkbox]')!;
      box.click();
      fixture.detectChanges();
      expect(input('password').type).toBe('text');
      box.click();
      fixture.detectChanges();
      expect(input('password').type).toBe('password');
    });
  });

  describe('inscription', () => {
    beforeEach(() => create('register'));

    it('affiche le titre, les règles, la confirmation et l’avertissement « pas d’email »', () => {
      expect(page().querySelector('h1')?.textContent).toBe('Créer un compte');
      expect(input('confirm')).not.toBeNull();
      expect(input('password').getAttribute('autocomplete')).toBe('new-password');
      expect(page().textContent).toContain('3 à 20 caractères');
      expect(page().textContent).toContain('il ne pourra pas être récupéré');
      expect(page().querySelector('.switch a')?.getAttribute('href')).toBe('/connexion');
    });

    it('accessibilité : le libellé ne contient que le nom ; aide et erreur reliées par aria-describedby', () => {
      const labels = Array.from(page().querySelectorAll('.field label')).map((label) => label.textContent?.trim());
      expect(labels).toEqual(['Pseudo', 'Mot de passe', 'Confirmer le mot de passe']);
      for (const label of Array.from(page().querySelectorAll<HTMLLabelElement>('.field label'))) {
        expect(page().querySelector(`#${label.htmlFor}`)?.tagName).toBe('INPUT');
      }
      const described = (name: string) =>
        (input(name).getAttribute('aria-describedby') ?? '').split(' ').map((id) => page().querySelector(`#${id}`)?.textContent?.trim());

      expect(described('password')).toEqual(['8 caractères au moins']);
      type('password', 'court');
      expect(described('password')).toEqual([
        '8 caractères au moins',
        'Mot de passe invalide : 8 caractères au moins (72 octets au plus).',
      ]);
      expect(input('password').getAttribute('aria-invalid')).toBe('true');
    });

    it('pseudo et mot de passe hors règles : refusés avant tout envoi', () => {
      type('username', 'Ré');
      type('password', 'court');
      type('confirm', 'court');
      submit();

      expect(errors()).toEqual([
        'Pseudo invalide : 3 à 20 caractères, lettres sans accent, chiffres, _ ou -.',
        'Mot de passe invalide : 8 caractères au moins (72 octets au plus).',
      ]);
    });

    it('les deux mots de passe doivent être identiques', () => {
      type('username', 'Reese');
      type('password', 'mot-de-passe-solide');
      type('confirm', 'mot-de-passe-solidE');
      submit();

      expect(errors()).toEqual(['Les deux mots de passe sont différents.']);
    });

    it('inscription réussie : seulement pseudo et mot de passe envoyés, puis retour à ?retour', () => {
      TestBed.resetTestingModule();
      create('register', '/rooms/K7P2QX');
      type('username', 'Reese');
      type('password', 'mot-de-passe-solide');
      type('confirm', 'mot-de-passe-solide');
      submit();

      const request = http.expectOne({ method: 'POST', url: '/api/auth/register' });
      expect(request.request.body).toEqual({ username: 'Reese', password: 'mot-de-passe-solide' });
      request.flush({ user: REESE }, { status: 201, statusText: 'Created' });

      expect(navigate).toHaveBeenCalledWith('/rooms/K7P2QX');
      // Le lien vers l'autre mode garde l'adresse de retour.
    });

    it('pseudo déjà pris : message du serveur, la saisie du pseudo est gardée', () => {
      type('username', 'Reese');
      type('password', 'mot-de-passe-solide');
      type('confirm', 'mot-de-passe-solide');
      submit();
      http
        .expectOne('/api/auth/register')
        .flush({ message: 'Ce pseudo est déjà pris' }, { status: 409, statusText: 'Conflict' });
      fixture.detectChanges();

      expect(page().querySelector('.message.error')?.textContent?.trim()).toBe('Ce pseudo est déjà pris');
      expect(input('username').value).toBe('Reese');
      expect(input('password').value).toBe('');
      expect(input('confirm').value).toBe('');
    });

    it('un double clic n’envoie qu’une seule inscription', () => {
      type('username', 'Reese');
      type('password', 'mot-de-passe-solide');
      type('confirm', 'mot-de-passe-solide');
      submit();
      submit();

      http.expectOne('/api/auth/register').flush({ user: REESE });
    });
  });

  it('le lien vers l’autre mode garde l’adresse de retour', () => {
    create('login', '/rooms/K7P2QX');

    expect(page().querySelector('.switch a')?.getAttribute('href')).toBe('/inscription?retour=%2Frooms%2FK7P2QX');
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
    expect(safeReturnUrl(null)).toBe('/');
    expect(safeReturnUrl('')).toBe('/');
    expect(safeReturnUrl('https://piege.example')).toBe('/');
    expect(safeReturnUrl('//piege.example')).toBe('/');
    expect(safeReturnUrl('/\\piege.example')).toBe('/');
    expect(safeReturnUrl('javascript:alert(1)')).toBe('/');
    expect(safeReturnUrl('/connexion')).toBe('/'); // pas de boucle entre les pages de compte
    expect(safeReturnUrl('/inscription?retour=/')).toBe('/');
  });
});
