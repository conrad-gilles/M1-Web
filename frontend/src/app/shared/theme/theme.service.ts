import { Injectable, signal } from '@angular/core';

export type Theme = 'light' | 'dark';

/** Couleurs d'accent proposées (définies dans styles.css, pour les deux thèmes). */
export const ACCENTS = ['green', 'blue', 'violet', 'pink', 'orange', 'cyan'] as const;
export type Accent = (typeof ACCENTS)[number];

const STORAGE_KEY = 'sharing_platform_theme';
const ACCENT_KEY = 'sharing_platform_accent';

/**
 * Mode clair ou sombre, et couleur d'accent. Première visite : la préférence
 * du système (prefers-color-scheme) et l'accent vert ; ensuite le choix de
 * l'utilisateur, retenu dans localStorage. Ils sont posés sur
 * <html data-theme="…" data-accent="…"> : les couleurs sont des variables CSS
 * (styles.css).
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly theme = signal<Theme>(this.initialTheme());
  readonly accent = signal<Accent>(this.initialAccent());

  constructor() {
    this.apply(this.theme());
    this.applyAccent(this.accent());
  }

  toggle(): void {
    this.use(this.theme() === 'dark' ? 'light' : 'dark');
  }

  use(theme: Theme): void {
    this.theme.set(theme);
    this.apply(theme);
    this.save(STORAGE_KEY, theme);
  }

  /** Bouton palette : une autre couleur de la liste, au hasard. */
  randomAccent(random: () => number = Math.random): Accent {
    const others = ACCENTS.filter((accent) => accent !== this.accent());
    const next = others[Math.min(others.length - 1, Math.floor(random() * others.length))];
    this.useAccent(next);
    return next;
  }

  useAccent(accent: Accent): void {
    this.accent.set(accent);
    this.applyAccent(accent);
    this.save(ACCENT_KEY, accent);
  }

  private apply(theme: Theme): void {
    document.documentElement.dataset['theme'] = theme;
  }

  private applyAccent(accent: Accent): void {
    document.documentElement.dataset['accent'] = accent;
  }

  private save(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Stockage indisponible : le choix vaut pour cette page.
    }
  }

  private initialTheme(): Theme {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // Stockage indisponible : préférence du système.
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  private initialAccent(): Accent {
    try {
      const saved = localStorage.getItem(ACCENT_KEY);
      if ((ACCENTS as readonly string[]).includes(saved ?? '')) return saved as Accent;
    } catch {
      // Stockage indisponible : accent par défaut.
    }
    return 'green';
  }
}
