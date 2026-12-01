import { Component, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { AuthService } from '../../shared/services/auth.service';
import { USERNAME_PATTERN, passwordRules, sameValues } from '../../shared/validation/account-rules';

export type AuthMode = 'login' | 'register';

/**
 * Adresse où revenir après la connexion (`?retour=/rooms/K7P2QX`). Seuls les
 * chemins de ce site sont acceptés : « //autre-site.fr » ou une adresse
 * complète renverraient l'utilisateur ailleurs (redirection ouverte).
 */
export function safeReturnUrl(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  if (raw.startsWith('/connexion') || raw.startsWith('/inscription')) return '/';
  return raw;
}

/**
 * Connexion (/connexion) ou création de compte (/inscription), selon
 * `data.mode` de la route. Un compte est facultatif : la page le rappelle.
 */
@Component({
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './auth-page.html',
  styleUrl: './auth-page.css',
})
export class AuthPageComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  /** Les erreurs du serveur restent en français et sont traduites à l'affichage. */
  readonly server = this.i18n.server;

  readonly mode: AuthMode = this.route.snapshot.data['mode'] === 'register' ? 'register' : 'login';
  readonly user = this.auth.user;
  readonly pending = signal(false);
  readonly error = signal('');
  readonly showPassword = signal(false);
  /** Paramètre `retour` à garder en passant de la connexion à l'inscription. */
  readonly returnQuery = this.route.snapshot.queryParamMap.get('retour');

  readonly form = new FormGroup(
    {
      username: new FormControl('', {
        nonNullable: true,
        // À la connexion, on ne fait que vérifier qu'un pseudo est saisi.
        validators: this.mode === 'register' ? [Validators.required, Validators.pattern(USERNAME_PATTERN)] : [Validators.required],
      }),
      password: new FormControl('', {
        nonNullable: true,
        validators: this.mode === 'register' ? [Validators.required, passwordRules] : [Validators.required],
      }),
      confirm: new FormControl(
        { value: '', disabled: this.mode !== 'register' },
        { nonNullable: true, validators: [Validators.required] },
      ),
    },
    { validators: sameValues('password', 'confirm') },
  );

  /** Message d'erreur d'un champ touché, ou ''. */
  fieldError(name: 'username' | 'password' | 'confirm'): string {
    const control = this.form.controls[name];
    if (!control.touched || control.valid) return '';
    if (control.hasError('required')) return this.t('auth.required');
    if (name === 'username') return this.t('auth.invalidUsername');
    if (name === 'password') return this.t('auth.invalidPassword');
    return '';
  }

  /** Identifiants de l'aide et de l'erreur d'un champ, pour aria-describedby (null s'il n'y en a pas). */
  describedBy(name: 'username' | 'password' | 'confirm'): string | null {
    const ids = [];
    if (this.mode === 'register' && name !== 'confirm') ids.push(`auth-${name}-help`);
    if (this.fieldError(name) || (name === 'confirm' && this.mismatch())) ids.push(`auth-${name}-error`);
    return ids.length ? ids.join(' ') : null;
  }

  /** Les deux mots de passe diffèrent (une fois la confirmation saisie). */
  mismatch(): boolean {
    return this.form.hasError('mismatch') && this.form.controls.confirm.touched;
  }

  submit(): void {
    if (this.pending()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const username = this.form.controls.username.value.trim();
    const password = this.form.controls.password.value;
    const request = this.mode === 'register' ? this.auth.register(username, password) : this.auth.login(username, password);

    this.pending.set(true);
    this.error.set('');
    request.subscribe({
      next: () => {
        this.pending.set(false);
        void this.router.navigateByUrl(safeReturnUrl(this.returnQuery));
      },
      error: (error: HttpErrorResponse) => {
        console.warn('[AuthPage] Échec', this.mode, error.status);
        this.pending.set(false);
        // On ne garde pas un mot de passe refusé dans le champ.
        this.form.controls.password.reset();
        this.form.controls.confirm.reset();
        const serverMessage: unknown = error.error?.message;
        this.error.set(
          typeof serverMessage === 'string' && serverMessage
            ? serverMessage
            : this.t(this.mode === 'register' ? 'auth.registerFailed' : 'auth.loginFailed'),
        );
      },
    });
  }
}
