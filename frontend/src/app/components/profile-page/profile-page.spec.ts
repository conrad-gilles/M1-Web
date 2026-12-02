import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { User } from '../../shared/models/user.model';
import { AuthService } from '../../shared/services/auth.service';
import { ProfilePageComponent } from './profile-page';

const REESE: User = {
  id: 'u1',
  username: 'Reese',
  displayName: 'Reese',
  avatarColor: 'teal',
  createdAt: '2026-12-01T10:00:00.000Z',
};

describe('ProfilePageComponent', () => {
  let fixture: ComponentFixture<ProfilePageComponent>;
  let http: HttpTestingController;
  let auth: AuthService;
  let navigate: ReturnType<typeof vi.spyOn>;

  const page = () => fixture.nativeElement as HTMLElement;
  const field = (id: string) => page().querySelector<HTMLInputElement>(`#${id}`)!;
  const type = (id: string, value: string) => {
    const input = field(id);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
  };
  const card = (title: string) =>
    Array.from(page().querySelectorAll<HTMLElement>('article')).find((article) => article.querySelector('h2')?.textContent === title)!;
  const submitIn = (title: string) => {
    card(title).querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    fixture.detectChanges();
  };
  const messageIn = (title: string) => card(title).querySelector('.message')?.textContent?.trim();

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    auth.user.set(REESE);
    navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    fixture = TestBed.createComponent(ProfilePageComponent);
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
    localStorage.clear();
  });

  it('montre le pseudo (définitif), le nom affiché et la couleur actuels', () => {
    expect(page().querySelector('h1')?.textContent).toBe('Mon compte');
    expect(page().querySelector('.username')?.textContent).toContain('Pseudo : Reese (il ne peut pas être changé)');
    expect(field('profile-name').value).toBe('Reese');
    const checked = page().querySelector<HTMLInputElement>('.colors input:checked')!;
    expect(checked.value).toBe('teal');
    expect(page().querySelectorAll('.colors input')).toHaveLength(6);
    expect(checked.getAttribute('aria-label')).toBe('Couleur sarcelle');
  });

  describe('profil', () => {
    it('l’aperçu suit la saisie ; vide, il montre le pseudo', () => {
      type('profile-name', 'éloïse');
      expect(page().querySelector('.preview .avatar')?.textContent).toBe('É');
      expect(page().querySelector('.preview b')?.textContent).toBe('éloïse');

      type('profile-name', '   ');
      expect(page().querySelector('.preview b')?.textContent).toBe('Reese');
    });

    it('enregistre le nom (sans espaces autour) et la couleur, puis le dit', () => {
      type('profile-name', '  Reese D. ');
      page().querySelector<HTMLInputElement>('.colors input[value="purple"]')!.click();
      fixture.detectChanges();
      expect(page().querySelector('.preview .avatar')?.classList).toContain('c2'); // violet

      submitIn('Profil');
      const request = http.expectOne({ method: 'PATCH', url: '/api/auth/me' });
      expect(request.request.body).toEqual({ displayName: 'Reese D.', avatarColor: 'purple' });
      request.flush({ user: { ...REESE, displayName: 'Reese D.', avatarColor: 'purple' } });
      fixture.detectChanges();

      expect(messageIn('Profil')).toBe('Profil enregistré.');
      expect(auth.user()?.avatarColor).toBe('purple');
    });

    it('nom vidé : le champ reprend le pseudo renvoyé par le serveur', () => {
      type('profile-name', '');
      submitIn('Profil');
      http.expectOne('/api/auth/me').flush({ user: REESE });
      fixture.detectChanges();

      expect(field('profile-name').value).toBe('Reese');
    });

    it('refus du serveur : son message, traduit en anglais', () => {
      submitIn('Profil');
      http.expectOne('/api/auth/me').flush({ message: "Couleur d'avatar inconnue" }, { status: 400, statusText: 'Bad Request' });
      fixture.detectChanges();
      expect(messageIn('Profil')).toBe("Couleur d'avatar inconnue");

      TestBed.inject(I18nService).use('en');
      fixture.detectChanges();
      expect(card('Profile').querySelector('.message')?.textContent?.trim()).toBe('Unknown avatar colour');
    });
  });

  describe('mot de passe', () => {
    const fill = (current: string, next: string, confirm = next) => {
      type('profile-current', current);
      type('profile-next', next);
      type('profile-confirm', confirm);
    };

    it('changé : envoie l’actuel et le nouveau, vide le formulaire, prévient pour les autres sessions', () => {
      fill('mot-de-passe-solide', 'nouveau-mot-de-passe');
      submitIn('Mot de passe');

      const request = http.expectOne({ method: 'POST', url: '/api/auth/password' });
      expect(request.request.body).toEqual({ current: 'mot-de-passe-solide', next: 'nouveau-mot-de-passe' });
      request.flush({ user: REESE });
      fixture.detectChanges();

      expect(messageIn('Mot de passe')).toBe('Mot de passe changé. Vos autres sessions (autres navigateurs) sont fermées.');
      expect(['profile-current', 'profile-next', 'profile-confirm'].map((id) => field(id).value)).toEqual(['', '', '']);
    });

    it('nouveau trop court ou confirmation différente : rien n’est envoyé', () => {
      fill('mot-de-passe-solide', 'court');
      submitIn('Mot de passe');
      expect(card('Mot de passe').textContent).toContain('Mot de passe invalide');

      fill('mot-de-passe-solide', 'nouveau-mot-de-passe', 'autre-chose-encore');
      submitIn('Mot de passe');
      expect(card('Mot de passe').textContent).toContain('Les deux mots de passe sont différents.');
      // http.verify() (afterEach) : aucune requête.
    });

    it('mot de passe actuel faux : message du serveur, champ « actuel » effacé', () => {
      fill('pas-le-bon', 'nouveau-mot-de-passe');
      submitIn('Mot de passe');
      http
        .expectOne('/api/auth/password')
        .flush({ message: 'Mot de passe actuel incorrect' }, { status: 403, statusText: 'Forbidden' });
      fixture.detectChanges();

      expect(messageIn('Mot de passe')).toBe('Mot de passe actuel incorrect');
      expect(field('profile-current').value).toBe('');
      expect(field('profile-next').value).toBe('nouveau-mot-de-passe');
    });

    it('un pseudo caché aide les gestionnaires de mots de passe, sans être lu ni atteint au clavier', () => {
      const hidden = card('Mot de passe').querySelector<HTMLInputElement>('input[autocomplete="username"]')!;
      expect(hidden.value).toBe('Reese');
      expect(hidden.tabIndex).toBe(-1);
      expect(hidden.getAttribute('aria-hidden')).toBe('true');
    });
  });

  describe('suppression du compte', () => {
    const button = () => card('Supprimer mon compte').querySelector<HTMLButtonElement>('button[type=submit]')!;
    const understand = () => {
      card('Supprimer mon compte').querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
      fixture.detectChanges();
    };

    it('bouton désactivé tant que le mot de passe et la case ne sont pas remplis', () => {
      expect(button().disabled).toBe(true);
      type('profile-delete-password', 'mot-de-passe-solide');
      expect(button().disabled).toBe(true);
      understand();
      expect(button().disabled).toBe(false);
    });

    it('supprimé : DELETE avec le mot de passe, plus de compte, retour à l’accueil', () => {
      type('profile-delete-password', 'mot-de-passe-solide');
      understand();
      submitIn('Supprimer mon compte');

      const request = http.expectOne({ method: 'DELETE', url: '/api/auth/me' });
      expect(request.request.body).toEqual({ password: 'mot-de-passe-solide' });
      request.flush(null, { status: 204, statusText: 'No Content' });

      expect(auth.user()).toBeNull();
      expect(navigate).toHaveBeenCalledWith('/');
    });

    it('mot de passe faux : le compte reste, message, mot de passe effacé', () => {
      type('profile-delete-password', 'pas-le-bon');
      understand();
      submitIn('Supprimer mon compte');
      http
        .expectOne('/api/auth/me')
        .flush({ message: 'Mot de passe actuel incorrect' }, { status: 403, statusText: 'Forbidden' });
      fixture.detectChanges();

      expect(card('Supprimer mon compte').querySelector('.message.error')?.textContent?.trim()).toBe('Mot de passe actuel incorrect');
      expect(field('profile-delete-password').value).toBe('');
      expect(auth.user()).toEqual(REESE);
      expect(navigate).not.toHaveBeenCalled();
    });
  });

  it('une action à la fois : pendant l’enregistrement, les autres boutons sont désactivés', () => {
    submitIn('Profil');

    expect(card('Mot de passe').querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
    expect(card('Profil').querySelector('button[type=submit]')?.textContent?.trim()).toBe('Enregistrement…');
    http.expectOne('/api/auth/me').flush({ user: REESE });
  });
});
