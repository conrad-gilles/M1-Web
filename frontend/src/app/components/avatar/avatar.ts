import { Component, computed, input } from '@angular/core';
import { AvatarColor } from '../../shared/models/user.model';

/**
 * Avatar d'un compte : l'initiale du nom sur un rond de couleur. Décoratif
 * (aria-hidden) : le nom est toujours écrit ou lu à côté.
 */
@Component({
  selector: 'app-avatar',
  template: `<span class="avatar" [attr.data-color]="color()" aria-hidden="true">{{ initial() }}</span>`,
  styles: `
    :host { display: inline-flex; }

    .avatar {
      display: inline-grid;
      place-items: center;
      width: var(--avatar-size, 2rem);
      height: var(--avatar-size, 2rem);
      border-radius: 50%;
      font-size: calc(var(--avatar-size, 2rem) * 0.5);
      font-weight: 700;
      color: var(--avatar-fg);
      background: var(--avatar-teal);
    }

    .avatar[data-color='blue'] { background: var(--avatar-blue); }
    .avatar[data-color='purple'] { background: var(--avatar-purple); }
    .avatar[data-color='pink'] { background: var(--avatar-pink); }
    .avatar[data-color='orange'] { background: var(--avatar-orange); }
    .avatar[data-color='green'] { background: var(--avatar-green); }
  `,
})
export class AvatarComponent {
  readonly name = input.required<string>();
  readonly color = input<AvatarColor>('teal');
  /** Première lettre du nom (un emoji ou une lettre accentuée compte pour un caractère). */
  readonly initial = computed(() => ([...this.name().trim()][0] ?? '?').toUpperCase());
}
