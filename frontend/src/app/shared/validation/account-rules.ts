import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';

/** Mêmes règles que le backend (backend/src/config.js). */
export const USERNAME_PATTERN = /^\s*[A-Za-z0-9_-]{3,20}\s*$/;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_BYTES = 72;
export const MAX_DISPLAY_NAME_LENGTH = 30;

/**
 * Mot de passe d'un compte : 8 caractères au moins (comptés comme le serveur,
 * un emoji vaut un caractère) et 72 octets au plus (limite de bcrypt).
 */
export const passwordRules: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
  const value = String(control.value ?? '');
  if (!value) return null; // « requis » est signalé à part
  const ok = [...value].length >= PASSWORD_MIN_LENGTH && new TextEncoder().encode(value).length <= PASSWORD_MAX_BYTES;
  return ok ? null : { password: true };
};

/** Deux champs d'un groupe doivent être identiques (mot de passe et sa confirmation). */
export function sameValues(first: string, second: string): ValidatorFn {
  return (group: AbstractControl): ValidationErrors | null => {
    const confirm = group.get(second);
    if (!confirm?.enabled || !confirm.value) return null;
    return group.get(first)?.value === confirm.value ? null : { mismatch: true };
  };
}
