import { Component, computed, inject, input, output, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatSnackBar } from '@angular/material/snack-bar';
import { I18nService } from '../../shared/i18n/i18n.service';
import { IconComponent } from '../../shared/icons/icon';
import { formatDuration } from '../../shared/local-media/local-media';
import { TreeNode, branchIds, buildMediaTree, filterMediaTree } from '../../shared/media-tree/media-tree';
import { Media } from '../../shared/models/media.model';
import { P2pError } from '../../shared/p2p/p2p-transfer';
import { P2pService } from '../../shared/p2p/p2p.service';
import { MediaService } from '../../shared/services/media.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { SyncService } from '../../shared/services/sync.service';
import { avatarClass, initialOf } from '../../shared/ui/avatar';
import { formatDate, formatMimeType, formatSize } from '../../shared/ui/format';

/** Durée d'affichage des notifications SnackBar, en millisecondes. */
const SNACKBAR_DURATION = 5000;

/**
 * Fichiers du salon en arborescence : une branche par participant, avec ses
 * dossiers et ses fichiers (envoyés, locaux ou partagés en direct). Un clic
 * sur un fichier le lance pour tout le salon ; à côté, le téléchargement et la
 * suppression. Recherche, tout déplier / replier.
 */
@Component({
  selector: 'app-media-tree',
  imports: [NgTemplateOutlet, IconComponent],
  templateUrl: './media-tree.html',
  styleUrl: './media-tree.css',
})
export class MediaTreeComponent {
  private readonly mediaService = inject(MediaService);
  private readonly p2p = inject(P2pService);
  private readonly sync = inject(SyncService);
  private readonly session = inject(RoomSessionService).session;
  private readonly snackBar = inject(MatSnackBar);
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly avatarClass = avatarClass;
  readonly initialOf = initialOf;

  /** Média dans le lecteur du salon (mis en avant). */
  readonly activeMediaId = input<string | null>(null);
  /** Fichier choisi : le lire pour tout le salon. */
  readonly selected = output<Media>();

  readonly media = signal<Media[]>([]);
  readonly error = signal('');
  readonly query = signal('');
  /** Branches repliées (toutes dépliées au départ). */
  readonly collapsed = signal<ReadonlySet<string>>(new Set());
  /** Suppression en cours (identifiant du média). */
  readonly deletingId = signal<string | null>(null);
  /** Téléchargement direct en préparation (identifiant du média). */
  readonly p2pDownloading = signal<string | null>(null);

  readonly tree = computed(() =>
    buildMediaTree(this.media(), this.sync.participants(), this.session()?.participant.id ?? null),
  );
  readonly shown = computed(() => filterMediaTree(this.tree(), this.query()));
  readonly searching = computed(() => this.query().trim() !== '');

  constructor() {
    this.load();
    // Un média ajouté, supprimé ou renommé dans le salon : l'arborescence suit.
    this.sync.mediaChanged$.pipe(takeUntilDestroyed()).subscribe(() => this.load());
  }

  load(): void {
    this.mediaService.all().subscribe({
      next: (items) => {
        this.media.set(items);
        this.error.set('');
      },
      error: () => this.error.set(this.t('tree.loadFailed')),
    });
  }

  /** Pendant une recherche, tout ce qui correspond reste déplié. */
  isOpen(node: TreeNode): boolean {
    return this.searching() || !this.collapsed().has(node.id);
  }

  toggle(node: TreeNode): void {
    const next = new Set(this.collapsed());
    if (next.has(node.id)) next.delete(node.id);
    else next.add(node.id);
    this.collapsed.set(next);
  }

  expandAll(): void {
    this.collapsed.set(new Set());
  }

  collapseAll(): void {
    this.collapsed.set(new Set(branchIds(this.tree())));
  }

  play(node: TreeNode): void {
    if (node.media && !node.unavailable) this.selected.emit(node.media);
  }

  onSearch(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  /** Comment le fichier est lu : envoyé au serveur, copie locale de chacun, ou partage direct. */
  sourceLabel(media: Media): string {
    const keys = { upload: 'tree.sourceUpload', local: 'tree.sourceLocal', p2p: 'tree.sourceP2p' } as const;
    return this.t(keys[media.source]);
  }

  /** Ligne d'informations sous le titre : format, taille, date ou durée. */
  meta(media: Media): string {
    const kind = media.kind === 'video' ? this.t('library.video') : this.t('library.audio');
    if (media.source === 'upload') {
      return `${formatMimeType(media.mimeType)} · ${formatSize(media.size, this.t)} · ${formatDate(media.createdAt, this.i18n.locale())}`;
    }
    const duration = formatDuration(media.duration ?? 0);
    return media.source === 'p2p'
      ? `${kind} · ${duration} · ${formatSize(media.size, this.t)}`
      : `${kind} · ${duration}`;
  }

  /** Nombre de fichiers sous une branche (affiché à côté de son nom). */
  count(node: TreeNode): number {
    return node.children.reduce((total, child) => total + (child.type === 'file' ? 1 : this.count(child)), 0);
  }

  // --- Téléchargement -------------------------------------------------------

  /** Participant dont l'appareil a ce fichier : celui qui le partage en direct, ou qui a ajouté ce fichier local. */
  private ownerOf(track: Media): { id: string; name: string } | null {
    if (track.source === 'p2p') return track.owner;
    if (track.source === 'local') return track.addedBy ?? null;
    return null;
  }

  ownerName(track: Media): string {
    return this.ownerOf(track)?.name ?? '';
  }

  /** Fichier d'un autre participant connecté : téléchargeable directement depuis son appareil. */
  canP2pDownload(track: Media): boolean {
    const owner = this.ownerOf(track);
    return (
      owner !== null &&
      owner.id !== this.session()?.participant.id &&
      this.sync.participants().some((participant) => participant.id === owner.id)
    );
  }

  /**
   * Téléchargement direct (P2P) : le fichier vient de l'appareil de l'autre
   * participant, sans passer par le serveur ni par le stockage (aucun quota).
   */
  async p2pDownload(track: Media): Promise<void> {
    if (this.p2pDownloading()) return;
    const name = this.ownerName(track);
    this.p2pDownloading.set(track.id);
    try {
      await this.p2p.download(track);
      this.notify(this.t('library.p2pDownloadStarted', { title: track.title, name }));
    } catch (error) {
      const code = error instanceof P2pError ? error.code : 'failed';
      console.warn('[MediaTree] Téléchargement direct impossible', code);
      const key =
        code === 'offline'
          ? 'player.p2pOffline'
          : code === 'not-shared'
            ? 'library.p2pDownloadNotShared'
            : code === 'insecure'
              ? 'player.p2pInsecure'
              : 'player.p2pFailed';
      this.notify(this.t(key, { name }));
    } finally {
      this.p2pDownloading.set(null);
    }
  }

  /**
   * Télécharge un média envoyé sous son nom d'origine. Avec Backblaze B2,
   * chaque téléchargement compte dans le quota gratuit de 1 Go par jour.
   */
  download(track: Media): void {
    this.mediaService.downloadUrl(track.id).subscribe({
      next: ({ url }) => {
        const link = document.createElement('a');
        link.href = url;
        link.download = track.originalName.split('/').pop() || track.title;
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
      },
      error: (error: HttpErrorResponse) => {
        console.error('[MediaTree] Téléchargement impossible', error.status);
        this.notify(this.messageOf(error, this.t('library.downloadFailed')));
      },
    });
  }

  // --- Suppression ---------------------------------------------------------

  /**
   * Flux : bouton Supprimer -> confirmation -> MediaService.remove ->
   * DELETE /api/media/:id -> 204 -> SnackBar + rechargement.
   *
   * Tous les participants peuvent supprimer un média du salon (le backend
   * n'a pas d'autre règle). 404 : le média n'existe plus (supprimé
   * entre-temps par un autre participant) ; on prévient et on recharge.
   */
  remove(track: Media): void {
    // Empêche les doubles clics pendant qu'une suppression est en cours.
    if (this.deletingId()) return;
    if (!confirm(this.t('library.confirmDelete', { title: track.title }))) return;

    this.deletingId.set(track.id);
    this.mediaService.remove(track.id).subscribe({
      next: () => {
        console.debug('[MediaTree] Média supprimé', track.id);
        this.deletingId.set(null);
        this.notify(this.t('library.deleted', { title: track.title }));
        this.load();
      },
      error: (error: HttpErrorResponse) => {
        console.error('[MediaTree] Suppression impossible', error.status);
        this.deletingId.set(null);
        if (error.status === 404) {
          this.notify(this.t('library.gone'));
          this.load();
          return;
        }
        this.notify(this.messageOf(error, this.t('library.deleteFailed')));
      },
    });
  }

  private notify(message: string): void {
    // Un message du serveur (en français) est traduit ; les autres le sont déjà.
    this.snackBar.open(this.i18n.server(message), 'OK', { duration: SNACKBAR_DURATION });
  }

  private messageOf(error: HttpErrorResponse, fallback: string): string {
    const serverMessage: unknown = error?.error?.message;
    return typeof serverMessage === 'string' && serverMessage.length > 0 ? serverMessage : fallback;
  }
}
