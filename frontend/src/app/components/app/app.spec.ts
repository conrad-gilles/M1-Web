import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { User } from '../../shared/models/user.model';
import { Component, TemplateRef, viewChild } from '@angular/core';
import { HeaderSlotService } from '../../shared/layout/header-slot.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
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
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('nav a')).map((a) => ({
      text: spoken(a),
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
    expect(links()).toEqual([{ text: 'Accueil', href: '/' }]); // le lien vers le salon est inutile ici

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
    expect(root.querySelector('header small')?.textContent).toBe('Listen and watch together, at the same moment');
    expect(button('EN').getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem('sharing_platform_language')).toBe('en');

    button('FR').click();
    fixture.detectChanges();
    expect(links()).toEqual([{ text: 'Accueil', href: '/' }]);
  });

  it('le bouton 🌙 / ☀️ passe en mode sombre puis en mode clair', () => {
    fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const toggle = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.theme-toggle')!;
    const start = document.documentElement.dataset['theme'];

    toggle.click();
    fixture.detectChanges();
    const switched = document.documentElement.dataset['theme'];
    expect(switched).not.toBe(start);
    expect(toggle.getAttribute('aria-pressed')).toBe(String(switched === 'dark'));
    expect(toggle.textContent?.trim()).toBe(switched === 'dark' ? '☀️' : '🌙');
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

      expect(root().querySelector('.login-link')).toBeNull();
      expect(root().querySelector('.account')).toBeNull();
      answerSession(null);
    });

    it('invité : lien « Se connecter » vers /connexion', () => {
      start();
      answerSession(null);

      expect(links()).toContainEqual({ text: 'Se connecter', href: '/connexion' });
      expect(root().querySelector('.account')).toBeNull();
      // L'icône 👤 (téléphones) est décorative : le nom du lien reste le texte.
      expect(root().querySelector('.login-link .icon')?.getAttribute('aria-hidden')).toBe('true');
    });

    it('le lien « Se connecter » garde la page en cours pour y revenir', async () => {
      start();
      answerSession(null);
      const router = TestBed.inject(Router);
      router.resetConfig([{ path: 'rooms/:code', component: PageWithBarComponent }]);
      expect(await router.navigateByUrl('/rooms/K7P2QX')).toBe(true);
      fixture.detectChanges();

      expect(root().querySelector('.login-link')?.getAttribute('href')).toBe('/connexion?retour=%2Frooms%2FK7P2QX');
    });

    it('connecté : avatar (initiale, couleur), nom affiché, bouton de déconnexion', () => {
      start();
      answerSession(REESE);

      const account = root().querySelector('.account')!;
      // Avatar et nom : un lien vers « Mon compte », nommé même quand le nom est masqué (téléphone).
      const link = account.querySelector('.account-link')!;
      expect(link.getAttribute('href')).toBe('/profil');
      expect(link.getAttribute('aria-label')).toBe('Compte de éloïse');
      const avatar = account.querySelector('.avatar')!;
      expect(avatar.textContent?.trim()).toBe('É');
      expect(avatar.getAttribute('data-color')).toBe('purple');
      expect(avatar.getAttribute('aria-hidden')).toBe('true');
      expect(account.querySelector('.account-name')?.textContent).toBe('éloïse');
      expect(spoken(account.querySelector('.logout')!)).toBe('Se déconnecter');
      // Lien vers la bibliothèque (caché sur téléphone, où il est sur « Mon compte »).
      expect(links()).toContainEqual({ text: 'Ma bibliothèque', href: '/bibliotheque' });
      expect(account.querySelector('.logout .icon')?.getAttribute('aria-hidden')).toBe('true');
      expect(root().querySelector('.login-link')).toBeNull();
    });

    it('déconnexion : POST /api/auth/logout, puis le lien « Se connecter » revient', () => {
      start();
      answerSession(REESE);

      root().querySelector<HTMLButtonElement>('.logout')!.click();
      http.expectOne({ method: 'POST', url: '/api/auth/logout' }).flush(null, { status: 204, statusText: 'No Content' });
      fixture.detectChanges();

      expect(root().querySelector('.account')).toBeNull();
      expect(links()).toContainEqual({ text: 'Se connecter', href: '/connexion' });
    });

    it('déconnexion ratée : le compte reste affiché, l’erreur est dans la console', () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      start();
      answerSession(REESE);

      root().querySelector<HTMLButtonElement>('.logout')!.click();
      http.expectOne('/api/auth/logout').flush(null, { status: 500, statusText: 'Error' });
      fixture.detectChanges();

      expect(root().querySelector('.account')).not.toBeNull();
      expect(error).toHaveBeenCalled();
    });

    it('en anglais : « Log in » et « Log out »', () => {
      start();
      answerSession(REESE);
      Array.from(root().querySelectorAll<HTMLButtonElement>('.language button')).find((b) => b.textContent === 'EN')!.click();
      fixture.detectChanges();

      expect(spoken(root().querySelector('.logout')!)).toBe('Log out');
      expect(root().querySelector('.account-link')?.getAttribute('aria-label')).toBe('éloïse’s account');
    });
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
});
