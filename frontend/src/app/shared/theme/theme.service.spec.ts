import { TestBed } from '@angular/core/testing';
import { ThemeService } from './theme.service';

const STORAGE_KEY = 'sharing_platform_theme';
const ACCENT_KEY = 'sharing_platform_accent';

describe('ThemeService', () => {
  const systemPrefersDark = (dark: boolean) =>
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: dark } as MediaQueryList);

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    // jsdom n'implémente pas matchMedia : on le fournit pour pouvoir le simuler.
    window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(ACCENT_KEY);
    delete document.documentElement.dataset['theme'];
    delete document.documentElement.dataset['accent'];
  });

  const create = () => {
    TestBed.resetTestingModule();
    return TestBed.inject(ThemeService);
  };

  it('première visite : suit la préférence du système', () => {
    systemPrefersDark(true);
    expect(create().theme()).toBe('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');

    systemPrefersDark(false);
    expect(create().theme()).toBe('light');
    expect(document.documentElement.dataset['theme']).toBe('light');
  });

  it('le bouton bascule entre clair et sombre, et le choix est retenu', () => {
    systemPrefersDark(false);
    const theme = create();

    theme.toggle();
    expect(theme.theme()).toBe('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('dark');

    theme.toggle();
    expect(theme.theme()).toBe('light');
  });

  it('le choix de l’utilisateur l’emporte sur le système', () => {
    localStorage.setItem(STORAGE_KEY, 'light');
    systemPrefersDark(true);

    expect(create().theme()).toBe('light');
  });
  it('accent : vert par défaut, puis une autre couleur au hasard, retenue', () => {
    const theme = create();
    expect(theme.accent()).toBe('green');
    expect(document.documentElement.dataset['accent']).toBe('green');

    // Le hasard choisit parmi les cinq autres couleurs, jamais la couleur actuelle.
    expect(theme.randomAccent(() => 0)).toBe('blue');
    expect(theme.randomAccent(() => 0)).toBe('green');
    expect(theme.randomAccent(() => 0.999)).toBe('cyan');
    expect(document.documentElement.dataset['accent']).toBe('cyan');
    expect(localStorage.getItem(ACCENT_KEY)).toBe('cyan');

    expect(create().accent()).toBe('cyan'); // rechargement : le choix est retrouvé
  });

  it('accent inconnu dans le stockage : retour au vert', () => {
    localStorage.setItem(ACCENT_KEY, 'fuchsia');
    expect(create().accent()).toBe('green');
  });
});
