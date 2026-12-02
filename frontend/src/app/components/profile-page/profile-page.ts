import { Component, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Observable } from 'rxjs';
import { I18nService } from '../../shared/i18n/i18n.service';
import { TranslationKey } from '../../shared/i18n/translations';
import { AVATAR_COLORS, AvatarColor } from '../../shared/models/user.model';
import { AuthService } from '../../shared/services/auth.service';
import { MAX_DISPLAY_NAME_LENGTH, passwordRules, sameValues } from '../../shared/validation/account-rules';
import { IconComponent } from '../../shared/icons/icon';
import { accountAvatarClass, initialOf } from '../../shared/ui/avatar';

type Action = 'profile' | 'password' | 'delete';
/** Résultat d'une action, affiché sous son formulaire. */
interface Status {
  kind: 'ok' | 'error';
  text: string;
}

/**
 * « Mon profil » (/profile, réservé aux comptes : voir authGuard). Nom affiché
 * et couleur de l'avatar, nouveau mot de passe (qui ferme les autres
 * sessions), suppression du compte. Les actions sensibles demandent le mot de
 * passe actuel : une session laissée ouverte ne suffit pas.
 */
@Component({
  imports: [ReactiveFormsModule, RouterLink, IconComponent],
  templateUrl: './profile-page.html',
  styleUrl: './profile-page.css',
})
export class ProfilePageComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly server = this.i18n.server;

  readonly user = this.auth.user;
  readonly colors = AVATAR_COLORS;
  readonly avatarClass = accountAvatarClass;
  readonly initialOf = initialOf;
  readonly maxName = MAX_DISPLAY_NAME_LENGTH;
  readonly pending = signal<Action | null>(null);
  readonly status = signal<Partial<Record<Action, Status>>>({});

  readonly profileForm = new FormGroup({
    displayName: new FormControl(this.user()?.displayName ?? '', {
      nonNullable: true,
      validators: [Validators.maxLength(MAX_DISPLAY_NAME_LENGTH)],
    }),
    avatarColor: new FormControl<AvatarColor>(this.user()?.avatarColor ?? 'teal', { nonNullable: true }),
  });

  readonly passwordForm = new FormGroup(
    {
      current: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
      next: new FormControl('', { nonNullable: true, validators: [Validators.required, passwordRules] }),
      confirm: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    },
    { validators: sameValues('next', 'confirm') },
  );

  readonly deleteForm = new FormGroup({
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    understood: new FormControl(false, { nonNullable: true, validators: [Validators.requiredTrue] }),
  });

  /** Nom montré dans l'aperçu de l'avatar : la saisie, ou le pseudo si elle est vide. */
  previewName(): string {
    return this.profileForm.controls.displayName.value.trim() || this.user()?.username || '?';
  }

  colorName(color: AvatarColor): string {
    return this.t('profile.colorName', { color: this.t(`avatar.${color}` as TranslationKey) });
  }

  saveProfile(): void {
    if (this.profileForm.invalid || this.pending()) return;
    const { displayName, avatarColor } = this.profileForm.getRawValue();
    this.run('profile', this.auth.updateProfile({ displayName: displayName.trim(), avatarColor }), 'profile.saved', 'profile.saveFailed', () => {
      this.profileForm.controls.displayName.setValue(this.user()?.displayName ?? '');
    });
  }

  changePassword(): void {
    if (this.pending()) return;
    if (this.passwordForm.invalid) {
      this.passwordForm.markAllAsTouched();
      return;
    }
    const { current, next } = this.passwordForm.getRawValue();
    this.run('password', this.auth.changePassword(current, next), 'profile.passwordChanged', 'profile.passwordFailed', () =>
      this.passwordForm.reset(),
    );
  }

  deleteAccount(): void {
    if (this.deleteForm.invalid || this.pending()) return;
    this.run('delete', this.auth.deleteAccount(this.deleteForm.controls.password.value), null, 'profile.deleteFailed', () =>
      void this.router.navigateByUrl('/'),
    );
  }

  /** Lance une action et affiche son résultat ; un mot de passe refusé est effacé. */
  private run(
    action: Action,
    request: Observable<unknown>,
    success: TranslationKey | null,
    fallback: TranslationKey,
    done: () => void,
  ): void {
    this.pending.set(action);
    this.status.update((all) => ({ ...all, [action]: undefined }));
    request.subscribe({
      next: () => {
        this.pending.set(null);
        if (success) this.status.update((all) => ({ ...all, [action]: { kind: 'ok', text: this.t(success) } }));
        done();
      },
      error: (error: HttpErrorResponse) => {
        console.warn('[ProfilePage] Échec', action, error.status);
        this.pending.set(null);
        if (action === 'password') this.passwordForm.controls.current.reset();
        if (action === 'delete') this.deleteForm.controls.password.reset();
        const serverMessage: unknown = error.error?.message;
        const text = typeof serverMessage === 'string' && serverMessage ? serverMessage : this.t(fallback);
        this.status.update((all) => ({ ...all, [action]: { kind: 'error', text } }));
      },
    });
  }

  /** Message d'un champ touché et invalide, ou ''. */
  fieldError(control: FormControl<string>, kind: 'password' | 'required'): string {
    if (!control.touched || control.valid) return '';
    if (control.hasError('required')) return this.t('auth.required');
    return kind === 'password' ? this.t('auth.invalidPassword') : '';
  }
}
