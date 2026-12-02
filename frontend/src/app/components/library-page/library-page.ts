import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse, HttpEventType } from '@angular/common/http';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { Subject, debounceTime, distinctUntilChanged } from 'rxjs';
import { I18nService } from '../../shared/i18n/i18n.service';
import { IconComponent } from '../../shared/icons/icon';
import { formatDuration } from '../../shared/local-media/local-media';
import { LibraryItem } from '../../shared/models/library.model';
import { AuthService } from '../../shared/services/auth.service';
import { LibraryService } from '../../shared/services/library.service';
import { LocalFilesService } from '../../shared/services/local-files.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { VideoConverterService } from '../../shared/services/video-converter.service';
import { formatDate, formatSize } from '../../shared/ui/format';
import { needsConversion } from '../../shared/video/video-conversion';

const PAGE_SIZE = 10;
/** Délai avant de lancer la recherche pendant la saisie. */
const SEARCH_DELAY_MS = 300;

type Source = LibraryItem['source'];

/** Résultat d'une action, affiché sous les tuiles (message du serveur en français, traduit à l'affichage). */
interface Notice {
  kind: 'success' | 'error';
  text: string;
}

/** Une liste de la page (« Dans le cloud » ou « Fichiers locaux ») : sa page, son total. */
class Section {
  readonly items = signal<LibraryItem[]>([]);
  readonly page = signal(1);
  readonly pages = signal(1);
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly error = signal('');
  constructor(readonly source: Source) {}
}

/**
 * « Ma médiathèque » (/library, réservée aux comptes : voir authGuard). Les
 * fichiers envoyés (cloud, avec l'espace utilisé) et les fichiers locaux
 * (seulement leurs métadonnées : le fichier reste sur l'appareil), prêts à
 * être ajoutés à n'importe quel salon. Recherche, renommage, suppression
 * (qui retire aussi l'élément des salons).
 */
@Component({
  imports: [NgTemplateOutlet, RouterLink, IconComponent],
  templateUrl: './library-page.html',
  styleUrl: './library-page.css',
})
export class LibraryPageComponent {
  private readonly library = inject(LibraryService);
  private readonly localFiles = inject(LocalFilesService);
  private readonly converter = inject(VideoConverterService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly server = this.i18n.server;
  readonly user = this.auth.user;
  readonly session = inject(RoomSessionService).session;

  readonly cloud = new Section('upload');
  readonly local = new Section('local');
  readonly query = signal('');
  readonly usedBytes = signal(0);
  readonly quotaBytes = signal(0);
  /** Part de l'espace utilisé, de 0 à 100. */
  readonly usagePercent = computed(() =>
    this.quotaBytes() > 0 ? Math.min(100, Math.round((100 * this.usedBytes()) / this.quotaBytes())) : 0,
  );

  /** Envoi ou ajout local en cours ; pourcentage de la conversion ou de l'envoi (null : inconnu). */
  readonly busy = signal<'converting' | 'upload' | 'local' | null>(null);
  readonly percent = signal<number | null>(null);
  readonly notice = signal<Notice | null>(null);
  /** Élément en cours d'action (renommage, suppression, ajout au salon) : une action à la fois. */
  readonly workingId = signal<string | null>(null);
  /** Éléments ajoutés au salon en cours depuis cette page. */
  readonly inRoom = signal<ReadonlySet<string>>(new Set());
  private readonly search$ = new Subject<string>();

  constructor() {
    this.load(this.cloud);
    this.load(this.local);
    this.search$
      .pipe(debounceTime(SEARCH_DELAY_MS), distinctUntilChanged(), takeUntilDestroyed(inject(DestroyRef)))
      .subscribe((query) => {
        this.query.set(query);
        for (const section of [this.cloud, this.local]) {
          section.page.set(1);
          this.load(section);
        }
      });
  }

  load(section: Section): void {
    section.loading.set(true);
    section.error.set('');
    this.library.list(section.page(), PAGE_SIZE, this.query(), section.source).subscribe({
      next: (result) => {
        // Après une suppression, la dernière page peut avoir disparu.
        if (result.items.length === 0 && section.page() > 1) {
          section.page.set(Math.max(1, result.pages));
          this.load(section);
          return;
        }
        section.items.set(result.items);
        section.pages.set(result.pages);
        section.total.set(result.total);
        section.loading.set(false);
        this.usedBytes.set(result.usedBytes);
        this.quotaBytes.set(result.quotaBytes);
      },
      error: (error: HttpErrorResponse) => {
        console.error('[LibraryPage] Chargement impossible', section.source, error.status);
        section.error.set(this.messageOf(error, this.t('mylib.loadFailed')));
        section.loading.set(false);
      },
    });
  }

  go(section: Section, page: number): void {
    if (page < 1 || page > section.pages() || page === section.page()) return;
    section.page.set(page);
    this.load(section);
  }

  // --- Affichage --------------------------------------------------------------------

  size = (bytes: number) => formatSize(bytes, this.t);

  kind(item: LibraryItem): string {
    return item.kind === 'video' ? this.t('library.video') : this.t('library.audio');
  }

  cloudMeta(item: LibraryItem): string {
    const date = formatDate(item.createdAt, this.i18n.locale());
    return `${this.kind(item)} · ${this.size(item.size)} · ${this.t('library.added', { date })}`;
  }

  localMeta(item: LibraryItem): string {
    return `${this.kind(item)} · ${formatDuration(item.duration ?? 0)} · ${this.size(item.size)}`;
  }

  onSearch(event: Event): void {
    this.search$.next((event.target as HTMLInputElement).value.trim());
  }

  // --- Envoi dans le cloud ----------------------------------------------------------

  async uploadCloud(event: Event): Promise<void> {
    let file = this.takeFile(event);
    if (!file || this.busy()) return;
    const title = titleOf(file);
    this.notice.set(null);

    // MOV, AVI, MKV : convertis en MP4 dans le navigateur, comme dans un salon.
    if (needsConversion(file)) {
      this.busy.set('converting');
      this.percent.set(null);
      try {
        file = await this.converter.toMp4(file, (percent) => this.percent.set(percent));
      } catch (error) {
        console.error('[LibraryPage] Conversion impossible', error);
        this.busy.set(null);
        this.notice.set({ kind: 'error', text: this.t('upload.conversionFailed') });
        return;
      }
    }

    this.busy.set('upload');
    this.percent.set(0);
    this.library.upload(file, title).subscribe({
      next: (httpEvent) => {
        if (httpEvent.type === HttpEventType.UploadProgress) {
          this.percent.set(httpEvent.total ? Math.round((100 * httpEvent.loaded) / httpEvent.total) : null);
          return;
        }
        if (httpEvent.type !== HttpEventType.Response || !httpEvent.body) return;
        this.busy.set(null);
        this.notice.set({ kind: 'success', text: this.t('mylib.uploaded', { title: httpEvent.body.title }) });
        this.cloud.page.set(1);
        this.load(this.cloud);
      },
      error: (error: HttpErrorResponse) => {
        console.error('[LibraryPage] Envoi impossible', error.status);
        this.busy.set(null);
        this.notice.set({ kind: 'error', text: this.messageOf(error, this.t('upload.failed')) });
      },
    });
  }

  // --- Fichier local (rien n'est envoyé) --------------------------------------------

  async rememberLocal(event: Event): Promise<void> {
    const file = this.takeFile(event);
    if (!file || this.busy()) return;
    this.busy.set('local');
    this.notice.set(null);
    try {
      const info = await this.localFiles.probe(file);
      this.library
        .declareLocal({
          title: titleOf(file),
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
            this.notice.set({ kind: 'success', text: this.t('mylib.localAdded', { title: item.title }) });
            this.local.page.set(1);
            this.load(this.local);
          },
          error: (error: HttpErrorResponse) => {
            this.busy.set(null);
            this.notice.set({ kind: 'error', text: this.messageOf(error, this.t('mylib.localFailed')) });
          },
        });
    } catch (error) {
      console.warn('[LibraryPage] Fichier local illisible', error);
      this.busy.set(null);
      this.notice.set({ kind: 'error', text: this.t('mylib.localUnreadable') });
    }
  }

  // --- Actions sur un élément -------------------------------------------------------

  addToRoom(item: LibraryItem): void {
    if (this.workingId()) return;
    this.workingId.set(item.id);
    this.notice.set(null);
    this.library.addToRoom(item.id).subscribe({
      next: () => {
        this.workingId.set(null);
        this.inRoom.update((ids) => new Set(ids).add(item.id));
        this.notice.set({ kind: 'success', text: this.t('mylib.added', { title: item.title }) });
      },
      error: (error: HttpErrorResponse) => {
        console.error('[LibraryPage] Ajout au salon impossible', error.status);
        this.workingId.set(null);
        this.notice.set({ kind: 'error', text: this.messageOf(error, this.t('mylib.addFailed')) });
      },
    });
  }

  rename(item: LibraryItem): void {
    if (this.workingId()) return;
    const title = prompt(this.t('library.renamePrompt'), item.title)?.trim();
    if (!title || title === item.title) return;
    this.workingId.set(item.id);
    this.notice.set(null);
    this.library.rename(item.id, title).subscribe({
      next: () => {
        this.workingId.set(null);
        this.load(this.sectionOf(item));
      },
      error: (error: HttpErrorResponse) => {
        console.error('[LibraryPage] Renommage impossible', error.status);
        this.workingId.set(null);
        this.notice.set({ kind: 'error', text: this.messageOf(error, this.t('mylib.renameFailed')) });
      },
    });
  }

  remove(item: LibraryItem): void {
    if (this.workingId() || !confirm(this.t('mylib.confirmDelete', { title: item.title }))) return;
    this.workingId.set(item.id);
    this.notice.set(null);
    this.library.remove(item.id).subscribe({
      next: () => {
        this.workingId.set(null);
        this.notice.set({ kind: 'success', text: this.t('mylib.deleted', { title: item.title }) });
        this.load(this.sectionOf(item));
      },
      error: (error: HttpErrorResponse) => {
        this.workingId.set(null);
        this.notice.set({ kind: 'error', text: this.messageOf(error, this.t('mylib.deleteFailed')) });
      },
    });
  }

  // --- Compte -----------------------------------------------------------------------

  signOut(): void {
    this.auth.logout().subscribe({
      next: () => void this.router.navigate(['/']),
      error: (error: unknown) => console.error('[LibraryPage] Déconnexion impossible', error),
    });
  }

  private sectionOf(item: LibraryItem): Section {
    return item.source === 'upload' ? this.cloud : this.local;
  }

  private messageOf(error: HttpErrorResponse, fallback: string): string {
    const serverMessage: unknown = error.error?.message;
    return typeof serverMessage === 'string' && serverMessage ? serverMessage : fallback;
  }

  /** Fichier choisi, puis le champ est vidé (le même fichier pourra être rechoisi). */
  private takeFile(event: Event): File | undefined {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    return file;
  }
}

/** Titre proposé pour un fichier : son nom, sans l'extension. */
function titleOf(file: File): string {
  return file.name.replace(/\.[^.]+$/, '') || file.name;
}
