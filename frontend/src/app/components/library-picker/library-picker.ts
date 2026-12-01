import { Component, DestroyRef, inject, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { debounceTime, distinctUntilChanged } from 'rxjs';
import { I18nService } from '../../shared/i18n/i18n.service';
import { formatBytes } from '../../shared/library/format-bytes';
import { formatDuration } from '../../shared/local-media/local-media';
import { LibraryItem } from '../../shared/models/library.model';
import { Media } from '../../shared/models/media.model';
import { LibraryService } from '../../shared/services/library.service';

const PAGE_SIZE = 5;
const SEARCH_DELAY_MS = 300;

/**
 * Onglet « Ma bibliothèque » de la carte d'ajout d'un salon (compte connecté) :
 * un clic ajoute un élément au salon, sans renvoyer le fichier.
 */
@Component({
  selector: 'app-library-picker',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './library-picker.html',
  styleUrl: './library-picker.css',
})
export class LibraryPickerComponent {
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
  readonly addingId = signal<string | null>(null);
  readonly message = signal<{ kind: 'ok' | 'error'; text: string } | null>(null);
  readonly search = new FormControl('', { nonNullable: true });
  readonly query = signal('');

  constructor() {
    this.load();
    this.search.valueChanges
      .pipe(debounceTime(SEARCH_DELAY_MS), distinctUntilChanged(), takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(() => {
        this.page.set(1);
        this.load();
      });
  }

  size = (bytes: number) => formatBytes(bytes, this.t);
  duration = formatDuration;

  /** Relit la bibliothèque (aussi appelé par la carte d'ajout après un envoi gardé). */
  load(): void {
    const query = this.search.value.trim();
    this.loading.set(true);
    this.error.set('');
    this.library.list(this.page(), PAGE_SIZE, query).subscribe({
      next: (result) => {
        this.items.set(result.items);
        this.pages.set(result.pages);
        this.query.set(query);
        this.loading.set(false);
      },
      error: (error: HttpErrorResponse) => {
        console.error('[LibraryPicker] Chargement impossible', error.status);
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

  add(item: LibraryItem): void {
    if (this.addingId()) return;
    this.addingId.set(item.id);
    this.message.set(null);
    this.library.addToRoom(item.id).subscribe({
      next: (media) => {
        this.addingId.set(null);
        this.message.set({ kind: 'ok', text: this.t('mylib.added', { title: item.title }) });
        this.added.emit(media);
      },
      error: (error: HttpErrorResponse) => {
        console.error('[LibraryPicker] Ajout impossible', error.status);
        this.addingId.set(null);
        this.message.set({ kind: 'error', text: this.messageOf(error, this.t('mylib.addFailed')) });
      },
    });
  }

  private messageOf(error: HttpErrorResponse, fallback: string): string {
    const serverMessage: unknown = error.error?.message;
    return typeof serverMessage === 'string' && serverMessage ? serverMessage : fallback;
  }
}
