import { Component, computed, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { IconComponent } from '../../shared/icons/icon';
import { AuthService } from '../../shared/services/auth.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { USERNAME_PATTERN, passwordRules, sameValues } from '../../shared/validation/account-rules';

type Mode = 'signIn' | 'create';
type Field = 'username' | 'password' | 'confirm';

/**
 * Adresse où revenir après la connexion (`?retour=/rooms/K7P2QX`). Seuls les
 * chemins de ce site sont acceptés : « //autre-site.fr » ou une adresse
 * complète renverraient l'utilisateur ailleurs (redirection ouverte).
 */
export function safeReturnUrl(raw: string | null): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return null;
  if (raw.startsWith('/account')) return null;
  return raw;
}

/**
 * Connexion ou création d'un compte (/account) — toujours facultatif : rien
 * n'y oblige, et sans compte tout fonctionne. La session est un cookie
 * httpOnly posé par le serveur (AuthService).
 */
@Component({
  imports: [ReactiveFormsModule, RouterLink, IconComponent],
  templateUrl: './account-page.html',
  styleUrl: './account-page.css',
})
export class AccountPageComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  /** Les erreurs du serveur restent en français et sont traduites à l'affichage. */
  readonly server = this.i18n.server;
  readonly session = inject(RoomSessionService).session;
  readonly user = this.auth.user;
  /** Paramètre `retour` : la page d'où l'on vient (posé par l'en-tête ou par authGuard). */
  private readonly returnUrl = safeReturnUrl(inject(ActivatedRoute).snapshot.queryParamMap.get('retour'));

  readonly mode = signal<Mode>('signIn');
  readonly showPassword = signal(false);
  readonly pending = signal(false);
  /** Message d'erreur du serveur (en français, traduit à l'affichage) ou du client. */
  readonly error = signal('');
  readonly form = new FormGroup(
    {
      username: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
      password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
      confirm: new FormControl({ value: '', disabled: true }, { nonNullable: true, validators: [Validators.required] }),
    },
    { validators: sameValues('password', 'confirm') },
  );

  /** Retour à l'endroit d'où l'on vient : le salon en cours, sinon l'accueil. */
  readonly back = computed(() => {
    const current = this.session();
    return current
      ? { link: ['/rooms', current.code], label: this.t('account.back', { code: current.code }) }
      : { link: ['/'], label: this.t('app.home') };
  });

  setMode(mode: Mode): void {
    this.mode.set(mode);
    this.error.set('');
    const { username, password, confirm } = this.form.controls;
    // À la connexion, on vérifie seulement qu'un pseudo et un mot de passe sont saisis.
    username.setValidators(mode === 'create' ? [Validators.required, Validators.pattern(USERNAME_PATTERN)] : [Validators.required]);
    password.setValidators(mode === 'create' ? [Validators.required, passwordRules] : [Validators.required]);
    if (mode === 'create') confirm.enable();
    else confirm.disable();
    username.updateValueAndValidity();
    password.updateValueAndValidity();
  }

  /** Message d'erreur d'un champ touché, ou ''. */
  fieldError(name: Field): string {
    const control = this.form.controls[name];
    if (!control.touched || control.valid) return '';
    if (control.hasError('required')) return this.t('auth.required');
    if (name === 'username') return this.t('auth.invalidUsername');
    if (name === 'password') return this.t('auth.invalidPassword');
    return '';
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
    const creating = this.mode() === 'create';
    const username = this.form.controls.username.value.trim();
    const password = this.form.controls.password.value;
    const request = creating ? this.auth.register(username, password) : this.auth.login(username, password);

    this.pending.set(true);
    this.error.set('');
    request.subscribe({
      next: () => {
        this.pending.set(false);
        if (this.returnUrl) void this.router.navigateByUrl(this.returnUrl);
        else void this.router.navigate(this.back().link);
      },
      error: (error: HttpErrorResponse) => {
        console.warn('[AccountPage] Échec', this.mode(), error.status);
        this.pending.set(false);
        // On ne garde pas un mot de passe refusé dans le champ.
        this.form.controls.password.reset();
        this.form.controls.confirm.reset();
        const serverMessage: unknown = error.error?.message;
        this.error.set(
          typeof serverMessage === 'string' && serverMessage
            ? serverMessage
            : this.t(creating ? 'auth.registerFailed' : 'auth.loginFailed'),
        );
      },
    });
  }
}
