import { Component, DestroyRef, inject, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { Subject, debounceTime, distinctUntilChanged } from 'rxjs';
import { I18nService } from '../../shared/i18n/i18n.service';
import { IconComponent } from '../../shared/icons/icon';
import { formatDuration } from '../../shared/local-media/local-media';
import { LibraryItem } from '../../shared/models/library.model';
import { Media } from '../../shared/models/media.model';
import { LibraryService } from '../../shared/services/library.service';
import { formatSize } from '../../shared/ui/format';

const PAGE_SIZE = 5;
/** Délai avant de lancer la recherche pendant la saisie. */
const SEARCH_DELAY_MS = 300;

/**
 * Onglet « Mon compte » du panneau d'ajout (seulement avec un compte) : les
 * médias de la bibliothèque perso (/api/library), à ajouter au salon en un
 * clic, sans renvoyer le fichier.
 */
@Component({
  selector: 'app-account-tab',
  imports: [RouterLink, IconComponent],
  templateUrl: './account-tab.html',
  styleUrl: './account-tab.css',
})
export class AccountTabComponent {
  private readonly library = inject(LibraryService);
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly server = this.i18n.server;

  /** Émis quand un élément vient d'être ajouté au salon. */
  readonly added = output<Media>();

  readonly items = signal<LibraryItem[]>([]);
  readonly page = signal(1);
  readonly pages = signal(1);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly query = signal('');
  readonly addingId = signal<string | null>(null);
  /** Éléments déjà ajoutés au salon depuis cet onglet. */
  readonly inRoom = signal<ReadonlySet<string>>(new Set());
  readonly message = signal<{ kind: 'success' | 'error'; text: string } | null>(null);
  private readonly search$ = new Subject<string>();

  constructor() {
    this.load();
    this.search$
      .pipe(debounceTime(SEARCH_DELAY_MS), distinctUntilChanged(), takeUntilDestroyed(inject(DestroyRef)))
      .subscribe((query) => {
        this.query.set(query);
        this.page.set(1);
        this.load();
      });
  }

  /** Relit la bibliothèque (aussi appelé par le panneau d'ajout après un envoi gardé). */
  load(): void {
    this.loading.set(true);
    this.error.set('');
    this.library.list(this.page(), PAGE_SIZE, this.query()).subscribe({
      next: (result) => {
        this.items.set(result.items);
        this.pages.set(result.pages);
        this.loading.set(false);
      },
      error: (error: HttpErrorResponse) => {
        console.error('[AccountTab] Chargement impossible', error.status);
        this.error.set(this.messageOf(error, this.t('mylib.loadFailed')));
        this.loading.set(false);
      },
    });
  }

  go(page: number): void {
    if (page < 1 || page > this.pages() || page === this.page()) return;
    this.page.set(page);
    this.load();
  }

  meta(item: LibraryItem): string {
    const kind = item.kind === 'video' ? this.t('library.video') : this.t('library.audio');
    if (item.source === 'upload') return `${this.t('library.cloud')} · ${kind} · ${formatSize(item.size, this.t)}`;
    return `${this.t('mylib.sourceLocal')} · ${kind} · ${formatDuration(item.duration ?? 0)}`;
  }

  add(item: LibraryItem): void {
    if (this.addingId()) return;
    this.addingId.set(item.id);
    this.message.set(null);
    this.library.addToRoom(item.id).subscribe({
      next: (media) => {
        this.addingId.set(null);
        this.inRoom.update((ids) => new Set(ids).add(item.id));
        this.message.set({ kind: 'success', text: this.t('mylib.added', { title: item.title }) });
        this.added.emit(media);
      },
      error: (error: HttpErrorResponse) => {
        console.error('[AccountTab] Ajout impossible', error.status);
        this.addingId.set(null);
        this.message.set({ kind: 'error', text: this.messageOf(error, this.t('mylib.addFailed')) });
      },
    });
  }

  onSearch(event: Event): void {
    this.search$.next((event.target as HTMLInputElement).value.trim());
  }

  private messageOf(error: HttpErrorResponse, fallback: string): string {
    const serverMessage: unknown = error.error?.message;
    return typeof serverMessage === 'string' && serverMessage ? serverMessage : fallback;
  }
}
