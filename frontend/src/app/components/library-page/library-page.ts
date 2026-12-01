import { Component, DestroyRef, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse, HttpEventType } from '@angular/common/http';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { debounceTime, distinctUntilChanged } from 'rxjs';
import { I18nService } from '../../shared/i18n/i18n.service';
import { formatBytes } from '../../shared/library/format-bytes';
import { formatDuration } from '../../shared/local-media/local-media';
import { LibraryItem } from '../../shared/models/library.model';
import { LibraryService } from '../../shared/services/library.service';
import { LocalFilesService } from '../../shared/services/local-files.service';
import { VideoConverterService } from '../../shared/services/video-converter.service';
import { needsConversion } from '../../shared/video/video-conversion';

const PAGE_SIZE = 10;
/** Délai avant de lancer la recherche pendant la saisie. */
const SEARCH_DELAY_MS = 300;

/** Résultat d'une action, affiché sous son formulaire. */
interface Status {
  kind: 'ok' | 'error';
  text: string;
}

/**
 * « Ma bibliothèque » (/bibliotheque, réservée aux comptes : voir authGuard).
 * Liste avec recherche et espace utilisé, envoi d'un fichier (MOV/AVI/MKV
 * convertis comme dans un salon), fichier local gardé sans l'envoyer, et
 * suppression (qui retire aussi l'élément des salons).
 */
@Component({
  imports: [ReactiveFormsModule],
  templateUrl: './library-page.html',
  styleUrl: './library-page.css',
})
export class LibraryPageComponent {
  private readonly library = inject(LibraryService);
  private readonly localFiles = inject(LocalFilesService);
  private readonly converter = inject(VideoConverterService);
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly server = this.i18n.server;

  readonly items = signal<LibraryItem[]>([]);
  readonly page = signal(1);
  readonly pages = signal(1);
  readonly usedBytes = signal(0);
  readonly quotaBytes = signal(0);
  readonly loading = signal(false);
  readonly listError = signal('');
  readonly search = new FormControl('', { nonNullable: true });
  /** Texte de la recherche affichée (pour le message « aucun résultat »). */
  readonly query = signal('');

  readonly title = new FormControl('', { nonNullable: true });
  readonly uploadPercent = signal<number | null>(null);
  readonly busy = signal<'upload' | 'converting' | 'local' | null>(null);
  readonly uploadStatus = signal<Status | null>(null);
  readonly localStatus = signal<Status | null>(null);
  readonly deletingId = signal<string | null>(null);
  readonly deleteStatus = signal<Status | null>(null);
  file?: File;
  private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');

  /** Part de l'espace utilisé, de 0 à 100. */
  readonly usagePercent = computed(() =>
    this.quotaBytes() > 0 ? Math.min(100, Math.round((100 * this.usedBytes()) / this.quotaBytes())) : 0,
  );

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

  load(): void {
    const query = this.search.value.trim();
    this.loading.set(true);
    this.listError.set('');
    this.library.list(this.page(), PAGE_SIZE, query).subscribe({
      next: (result) => {
        // Après une suppression, la dernière page peut avoir disparu.
        if (result.items.length === 0 && this.page() > 1) {
          this.page.set(Math.max(1, result.pages));
          this.load();
          return;
        }
        this.items.set(result.items);
        this.pages.set(result.pages);
        this.usedBytes.set(result.usedBytes);
        this.quotaBytes.set(result.quotaBytes);
        this.query.set(query);
        this.loading.set(false);
      },
      error: (error: HttpErrorResponse) => {
        console.error('[LibraryPage] Chargement impossible', error.status);
        this.listError.set(this.messageOf(error, this.t('mylib.loadFailed')));
        this.loading.set(false);
      },
    });
  }

  go(page: number): void {
    if (page < 1 || page > this.pages() || page === this.page()) return;
    this.page.set(page);
    this.load();
  }

  // --- Envoi d'un fichier --------------------------------------------------------

  choose(event: Event): void {
    this.file = (event.target as HTMLInputElement).files?.[0];
    this.uploadStatus.set(null);
  }

  async upload(): Promise<void> {
    if (!this.file || this.busy()) return;
    let file = this.file;
    const title = this.title.value.trim() || file.name;
    this.uploadStatus.set(null);

    // MOV, AVI, MKV : convertis en MP4 dans le navigateur, comme dans un salon.
    if (needsConversion(file)) {
      this.busy.set('converting');
      this.uploadPercent.set(null);
      try {
        file = await this.converter.toMp4(file, (percent) => this.uploadPercent.set(percent));
      } catch (error) {
        console.error('[LibraryPage] Conversion impossible', error);
        this.busy.set(null);
        this.uploadStatus.set({ kind: 'error', text: this.t('upload.conversionFailed') });
        return;
      }
    }

    this.busy.set('upload');
    this.uploadPercent.set(0);
    this.library.upload(file, title).subscribe({
      next: (event) => {
        if (event.type === HttpEventType.UploadProgress) {
          this.uploadPercent.set(event.total ? Math.round((100 * event.loaded) / event.total) : null);
          return;
        }
        if (event.type !== HttpEventType.Response || !event.body) return;
        this.busy.set(null);
        this.file = undefined;
        this.title.setValue('');
        const input = this.fileInput()?.nativeElement;
        if (input) input.value = '';
        this.uploadStatus.set({ kind: 'ok', text: this.t('mylib.uploaded', { title: event.body.title }) });
        this.page.set(1);
        this.load();
      },
      error: (error: HttpErrorResponse) => {
        console.error('[LibraryPage] Envoi impossible', error.status);
        this.busy.set(null);
        this.uploadStatus.set({ kind: 'error', text: this.messageOf(error, this.t('upload.failed')) });
      },
    });
  }

  // --- Fichier local (rien n'est envoyé) -------------------------------------------

  async keepLocal(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file || this.busy()) return;
    this.busy.set('local');
    this.localStatus.set(null);
    try {
      const info = await this.localFiles.probe(file);
      this.library
        .declareLocal({
          title: file.name,
          duration: info.duration,
          kind: info.kind,
          originalName: file.name,
          mimeType: file.type,
          size: file.size,
          lastModified: file.lastModified,
        })
        .subscribe({
          next: (item) => {
            this.busy.set(null);
            input.value = '';
            this.localStatus.set({ kind: 'ok', text: this.t('mylib.localAdded', { title: item.title }) });
            this.page.set(1);
            this.load();
          },
          error: (error: HttpErrorResponse) => {
            this.busy.set(null);
            this.localStatus.set({ kind: 'error', text: this.messageOf(error, this.t('mylib.localFailed')) });
          },
        });
    } catch (error) {
      console.warn('[LibraryPage] Fichier local illisible', error);
      this.busy.set(null);
      input.value = '';
      this.localStatus.set({ kind: 'error', text: this.t('mylib.localUnreadable') });
    }
  }

  // --- Suppression ------------------------------------------------------------------

  remove(item: LibraryItem): void {
    if (this.deletingId() || !window.confirm(this.t('mylib.confirmDelete', { title: item.title }))) return;
    this.deletingId.set(item.id);
    this.deleteStatus.set(null);
    this.library.remove(item.id).subscribe({
      next: () => {
        this.deletingId.set(null);
        this.deleteStatus.set({ kind: 'ok', text: this.t('mylib.deleted', { title: item.title }) });
        this.load();
      },
      error: (error: HttpErrorResponse) => {
        this.deletingId.set(null);
        this.deleteStatus.set({ kind: 'error', text: this.messageOf(error, this.t('mylib.deleteFailed')) });
      },
    });
  }

  private messageOf(error: HttpErrorResponse, fallback: string): string {
    const serverMessage: unknown = error.error?.message;
    return typeof serverMessage === 'string' && serverMessage ? serverMessage : fallback;
  }
}
