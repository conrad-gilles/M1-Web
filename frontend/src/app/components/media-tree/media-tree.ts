import { Component, computed, inject, input, output, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { I18nService } from '../../shared/i18n/i18n.service';
import { TreeNode, branchIds, buildMediaTree, filterMediaTree } from '../../shared/media-tree/media-tree';
import { Media } from '../../shared/models/media.model';
import { MediaService } from '../../shared/services/media.service';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { SyncService } from '../../shared/services/sync.service';

/**
 * Fichiers du salon en arborescence : une branche par participant, avec ses
 * dossiers et ses fichiers (envoyés, locaux ou partagés en direct). Un clic
 * sur un fichier le lance pour tout le salon. Recherche, tout déplier / replier.
 */
@Component({
  selector: 'app-media-tree',
  imports: [NgTemplateOutlet],
  templateUrl: './media-tree.html',
  styleUrl: './media-tree.css',
})
export class MediaTreeComponent {
  private readonly mediaService = inject(MediaService);
  private readonly sync = inject(SyncService);
  private readonly session = inject(RoomSessionService).session;
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;

  /** Média dans le lecteur du salon (mis en avant). */
  readonly activeMediaId = input<string | null>(null);
  /** Fichier choisi : le lire pour tout le salon. */
  readonly selected = output<Media>();

  readonly media = signal<Media[]>([]);
  readonly error = signal('');
  readonly query = signal('');
  /** Branches repliées (toutes dépliées au départ). */
  readonly collapsed = signal<ReadonlySet<string>>(new Set());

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

  /** Nombre de fichiers sous une branche (affiché à côté de son nom). */
  count(node: TreeNode): number {
    return node.children.reduce((total, child) => total + (child.type === 'file' ? 1 : this.count(child)), 0);
  }
}
