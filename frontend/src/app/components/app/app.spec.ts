import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { User } from '../../shared/models/user.model';
import { Component, TemplateRef, viewChild } from '@angular/core';
import { HeaderSlotService } from '../../shared/layout/header-slot.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { AuthService } from '../../shared/services/auth.service';
import { ThemeService } from '../../shared/theme/theme.service';
import { AppComponent } from './app';

/** Une page qui fournit sa barre à l'en-tête, comme la page du salon. */
@Component({ template: '<ng-template #bar><span class="room-bar">Code K7P2QX</span></ng-template>' })
class PageWithBarComponent {
  readonly bar = viewChild.required<TemplateRef<unknown>>('bar');
}

describe('AppComponent', () => {
  let fixture: ComponentFixture<AppComponent>;

  /** Texte tel qu'un lecteur d'écran le lit : sans les icônes décoratives (aria-hidden). */
  const spoken = (element: Element) => {
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove());
    return copy.textContent?.trim();
  };
  const links = () =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('nav a:not(.sign-in)')).map((a) => ({
      text: a.textContent?.trim(),
      href: a.getAttribute('href'),
    }));

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
  });

  afterEach(() => localStorage.clear());

  it('affiche le nom du site et le lien vers l’accueil', () => {
    fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('header b')?.textContent).toContain('Sharing Platform');
    expect(links()).toEqual([{ text: 'Accueil', href: '/' }]);
  });

  it('dans un salon, la barre du salon remplace le nom du site dans l’en-tête', () => {
    TestBed.inject(RoomSessionService).open({
      room: { code: 'K7P2QX', participants: [], expiresAt: '2026-12-01T10:00:00.000Z' },
      participant: { id: 'p1', name: 'Alex' },
      token: 'jeton',
    });
    fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const slot = TestBed.inject(HeaderSlotService);
    expect(slot.hasOutlet()).toBe(true);
    const header = () => (fixture.nativeElement as HTMLElement).querySelector('header')!;

    const page = TestBed.createComponent(PageWithBarComponent);
    page.detectChanges();
    slot.content.set(page.componentInstance.bar());
    fixture.detectChanges();

    expect(header().querySelector('.room-bar')?.textContent).toBe('Code K7P2QX');
    expect(header().querySelector('b')).toBeNull(); // plus de « Sharing Platform »
    // Le logo remplace le lien « Accueil » ; le lien vers le salon est inutile ici.
    expect(links()).toEqual([]);
    expect(header().querySelector('a.brand')?.getAttribute('aria-label')).toBe('Accueil');
    expect(header().querySelector('a.brand')?.getAttribute('href')).toBe('/');

    slot.content.set(null);
    fixture.detectChanges();
    expect(header().querySelector('b')?.textContent).toContain('Sharing Platform');
    expect(links().map((link) => link.text)).toEqual(['Accueil', 'Salon K7P2QX']);
  });

  it('le bouton EN passe toute l’interface en anglais, FR la remet en français', () => {
    fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const button = (label: string) =>
      Array.from(root.querySelectorAll<HTMLButtonElement>('.language button')).find((b) => b.textContent === label)!;

    expect(button('FR').getAttribute('aria-pressed')).toBe('true');

    button('EN').click();
    fixture.detectChanges();
    expect(links()).toEqual([{ text: 'Home', href: '/' }]);
    expect(button('EN').getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem('sharing_platform_language')).toBe('en');

    button('FR').click();
    fixture.detectChanges();
    expect(links()).toEqual([{ text: 'Accueil', href: '/' }]);
  });

  it('le bouton lune / soleil passe en mode sombre puis en mode clair', () => {
    fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const toggle = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.theme-toggle')!;
    const start = document.documentElement.dataset['theme'];

    toggle.click();
    fixture.detectChanges();
    const switched = document.documentElement.dataset['theme'];
    expect(switched).not.toBe(start);
    expect(toggle.getAttribute('aria-pressed')).toBe(String(switched === 'dark'));
    expect(toggle.querySelector('app-icon')?.getAttribute('data-icon')).toBe(switched === 'dark' ? 'sun' : 'moon');
    expect(toggle.title).toBe(switched === 'dark' ? 'Passer en mode clair' : 'Passer en mode sombre');

    toggle.click();
    fixture.detectChanges();
    expect(document.documentElement.dataset['theme']).toBe(start);
  });

  describe('compte (facultatif) dans l’en-tête', () => {
    const REESE: User = {
      id: 'u1',
      username: 'reese06',
      displayName: 'éloïse',
      avatarColor: 'purple',
      createdAt: '2026-12-01T10:00:00.000Z',
    };
    let http: HttpTestingController;
    const root = () => fixture.nativeElement as HTMLElement;
    const menu = () => root().querySelector<HTMLDetailsElement>('.account-menu');
    const signOutButton = () =>
      Array.from(menu()!.querySelectorAll('button')).find((b) => b.textContent?.includes('Se déconnecter'))!;
    const start = () => {
      fixture = TestBed.createComponent(AppComponent);
      http = TestBed.inject(HttpTestingController);
      fixture.detectChanges();
    };
    const answerSession = (user: User | null) => {
      const request = http.expectOne({ method: 'GET', url: '/api/auth/me' });
      if (user) request.flush({ user });
      else request.flush({ message: 'Connexion requise' }, { status: 401, statusText: 'Unauthorized' });
      fixture.detectChanges();
    };

    afterEach(() => http.verify());

    it('vérifie la session au démarrage ; rien n’est affiché avant la réponse', () => {
      start();

      expect(root().querySelector('nav a.sign-in')).toBeNull();
      expect(menu()).toBeNull();
      answerSession(null);
    });

    it('invité : un lien discret « Se connecter » vers /account', () => {
      start();
      answerSession(null);

      const signIn = root().querySelector<HTMLAnchorElement>('nav a.sign-in')!;
      expect(spoken(signIn)).toBe('Se connecter');
      expect(signIn.getAttribute('href')).toBe('/account');
      expect(menu()).toBeNull();
    });

    it('le lien « Se connecter » garde la page en cours pour y revenir', async () => {
      start();
      answerSession(null);
      const router = TestBed.inject(Router);
      router.resetConfig([{ path: 'rooms/:code', component: PageWithBarComponent }]);
      expect(await router.navigateByUrl('/rooms/K7P2QX')).toBe(true);
      fixture.detectChanges();

      expect(root().querySelector('nav a.sign-in')?.getAttribute('href')).toBe('/account?retour=%2Frooms%2FK7P2QX');
    });

    it('connecté : menu du compte (pastille de sa couleur, nom affiché, bibliothèque, profil, déconnexion)', () => {
      start();
      answerSession(REESE);

      expect(root().querySelector('nav a.sign-in')).toBeNull();
      // Le nom accessible vient du contenu (préfixe masqué + nom visible) : il contient le texte visible.
      expect(menu()!.querySelector('summary')?.getAttribute('aria-label')).toBeNull();
      expect(menu()!.querySelector('summary')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Mon compte : Ééloïse');
      const avatar = menu()!.querySelector('.account-avatar')!;
      expect(avatar.textContent?.trim()).toBe('É');
      expect(avatar.classList).toContain('c2'); // violet
      expect(avatar.getAttribute('aria-hidden')).toBe('true');
      expect(menu()!.querySelector('.account-name')?.textContent).toBe('éloïse');
      expect(Array.from(menu()!.querySelectorAll('.menu-panel a')).map((a) => a.getAttribute('href'))).toEqual([
        '/library',
        '/profile',
      ]);
    });

    it('déconnexion : POST /api/auth/logout, puis le lien « Se connecter » revient', () => {
      start();
      answerSession(REESE);

      signOutButton().click();
      http.expectOne({ method: 'POST', url: '/api/auth/logout' }).flush(null, { status: 204, statusText: 'No Content' });
      fixture.detectChanges();

      expect(menu()).toBeNull();
      expect(root().querySelector('nav a.sign-in')).not.toBeNull();
    });

    it('déconnexion ratée : le compte reste affiché, l’erreur est dans la console', () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      start();
      answerSession(REESE);

      signOutButton().click();
      http.expectOne('/api/auth/logout').flush(null, { status: 500, statusText: 'Error' });
      fixture.detectChanges();

      expect(menu()).not.toBeNull();
      expect(error).toHaveBeenCalled();
    });

    it('en anglais : « Sign in », puis le menu du compte traduit', () => {
      start();
      answerSession(null);
      Array.from(root().querySelectorAll<HTMLButtonElement>('.language button')).find((b) => b.textContent === 'EN')!.click();
      fixture.detectChanges();
      expect(spoken(root().querySelector('nav a.sign-in')!)).toBe('Sign in');

      TestBed.inject(AuthService).user.set(REESE);
      fixture.detectChanges();
      expect(menu()!.querySelector('summary')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('My account: Ééloïse');
      expect(signOutButtonEn()).toBeDefined();
    });
    const signOutButtonEn = () =>
      Array.from(menu()!.querySelectorAll('button')).find((b) => b.textContent?.includes('Sign out'));
  });

  it('propose de revenir au salon en cours, et suit la session', () => {
    fixture = TestBed.createComponent(AppComponent);
    const session = TestBed.inject(RoomSessionService);

    session.open({
      room: { code: 'K7P2QX', participants: [], expiresAt: '2026-11-16T10:00:00.000Z' },
      participant: { id: 'p1', name: 'Alex' },
      token: 'jeton',
    });
    fixture.detectChanges();
    expect(links()).toContainEqual({ text: 'Salon K7P2QX', href: '/rooms/K7P2QX' });

    session.close();
    fixture.detectChanges();
    expect(links()).toEqual([{ text: 'Accueil', href: '/' }]);
  });
  it('le bouton palette change la couleur d’accent, au hasard parmi les autres', () => {
    fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const theme = TestBed.inject(ThemeService);
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.accent-toggle')!;
    const before = theme.accent();

    expect(button.getAttribute('aria-label')).toBe('Changer la couleur d’accent');
    button.click();
    fixture.detectChanges();

    expect(theme.accent()).not.toBe(before);
    expect(document.documentElement.dataset['accent']).toBe(theme.accent());
    expect(button.title).toMatch(/^Changer la couleur d’accent \((bleu|violet|rose|orange|cyan|vert)\)$/);
  });

});
