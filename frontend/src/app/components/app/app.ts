import { Component, inject } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink, RouterOutlet } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { HeaderSlotService } from '../../shared/layout/header-slot.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { ThemeService } from '../../shared/theme/theme.service';

@Component({
  selector: 'app-root',
  imports: [NgTemplateOutlet, RouterLink, RouterOutlet],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class AppComponent {
  readonly session = inject(RoomSessionService).session;
  readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly language = this.i18n.language;
  readonly theme = inject(ThemeService);
  /** Dans un salon : la barre du salon à la place du nom du site. */
  readonly slot = inject(HeaderSlotService);

  constructor() {
    this.slot.hasOutlet.set(true);
  }
}
