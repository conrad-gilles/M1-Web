import { Component, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { I18nService } from '../../shared/i18n/i18n.service';
import { IconComponent } from '../../shared/icons/icon';
import { ProbedFile, matchFolder, readFolder } from '../../shared/local-media/local-folder';
import { LocalFileInfo, formatDuration } from '../../shared/local-media/local-media';
import { Media } from '../../shared/models/media.model';
import { P2pService } from '../../shared/p2p/p2p.service';
import { LocalFilesService } from '../../shared/services/local-files.service';
import { MediaService } from '../../shared/services/media.service';
import { RoomSessionService } from '../../shared/services/room-session.service';

/**
 * « Partager en direct (P2P) » : le fichier reste sur l'appareil de celui qui
 * le partage et part directement vers les autres navigateurs (WebRTC), en
 * qualité d'origine. Fonction distincte de l'envoi et des fichiers locaux.
 */
@Component({
  selector: 'app-p2p-share',
  imports: [ReactiveFormsModule, IconComponent],
  templateUrl: './p2p-share.html',
  styleUrl: '../media-library/media-library.css',
})
export class P2pShareComponent {
  private readonly media = inject(MediaService);
  private readonly localFiles = inject(LocalFilesService);
  private readonly p2p = inject(P2pService);
  private readonly session = inject(RoomSessionService).session;
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly server = this.i18n.server;

  /** Émis quand le partage a été ajouté au salon. */
  readonly shared = output<Media>();

  readonly title = new FormControl('', { nonNullable: true });
  readonly file = signal<File | null>(null);
  readonly info = signal<LocalFileInfo | null>(null);
  readonly reading = signal(false);
  readonly sending = signal(false);
  readonly error = signal('');
  readonly success = signal('');
  private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('p2pInput');

  // --- Dossier entier ---------------------------------------------------------------
  readonly folderBusy = signal(false);
  readonly folderProgress = signal<{ done: number; total: number } | null>(null);
  readonly folderResult = signal('');
  readonly folderProblems = signal<string[]>([]);
  readonly folderError = signal('');

  formatDuration = formatDuration;

  /** Le navigateur lit la durée du fichier (le lecteur de la salle la connaît ainsi d'avance). */
  async choose(event: Event): Promise<void> {
    const selected = (event.target as HTMLInputElement).files?.[0] ?? null;
    this.file.set(selected);
    this.info.set(null);
    this.error.set('');
    this.success.set('');
    if (!selected) return;
    this.reading.set(true);
    try {
      this.info.set(await this.localFiles.probe(selected));
      // Choisir le fichier suffit : il est partagé aussitôt sa durée lue.
      this.share();
    } catch (error) {
      console.warn('[P2pShare] Fichier illisible', error);
      this.file.set(null);
      this.error.set(this.t('local.unreadable'));
    } finally {
      this.reading.set(false);
    }
  }

  /**
   * Partage en direct tous les fichiers audio et vidéo d'un dossier (sous-
   * dossiers compris) : le navigateur lit leurs durées, rien n'est envoyé, et
   * chaque fichier devient un partage direct du salon. Un dossier déjà partagé
   * par ce participant (page rechargée) est repris tel quel : ses fichiers ne
   * sont pas ajoutés une seconde fois, ils sont simplement de nouveau partagés.
   */
  async chooseFolder(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const chosen = readFolder(Array.from(input.files ?? []));
    this.folderResult.set('');
    this.folderProblems.set([]);
    this.folderError.set('');
    if (!chosen) return;
    if (chosen.files.length === 0) {
      this.folderError.set(this.t('local.folderEmpty'));
      input.value = '';
      return;
    }

    this.folderBusy.set(true);
    try {
      const probed: ProbedFile[] = [];
      const unreadable: string[] = [];
      this.folderProgress.set({ done: 0, total: chosen.files.length });
      for (const entry of chosen.files) {
        try {
          probed.push({ ...entry, info: await this.localFiles.probe(entry.file) });
        } catch {
          unreadable.push(entry.path);
        }
        this.folderProgress.set({ done: probed.length + unreadable.length, total: chosen.files.length });
      }
      if (probed.length === 0) {
        this.folderError.set(this.t('local.folderUnreadable', { files: unreadable.join(', ') }));
        return;
      }

      // Déjà partagé par moi (même dossier, même chemin, même durée) : on le repartage seulement.
      const me = this.session()?.participant.id;
      const room = await firstValueFrom(this.media.folder(chosen.folder));
      const match = matchFolder(room, probed, (media) => media.source === 'p2p' && media.owner?.id === me);
      const toShare = [...match.added, ...match.mismatched.map(({ file }) => file)];

      let added: Media[] = [];
      if (toShare.length > 0) {
        added = await firstValueFrom(
          this.media.declareP2pFolder(
            chosen.folder,
            toShare.map((file) => ({
              originalName: file.path,
              duration: file.info.duration,
              kind: file.info.kind,
              mimeType: file.file.type,
              size: file.file.size,
            })),
          ),
        );
      }
      // Le dossier reste ici : cette page diffuse chacun de ses fichiers aux autres.
      this.localFiles.rememberFolder(chosen.folder, chosen.files);
      const byPath = new Map(toShare.map((file) => [file.path, file]));
      const shared = [
        ...match.linked,
        ...added.flatMap((media) => {
          const file = byPath.get(media.originalName);
          return file ? [{ media, file }] : [];
        }),
      ];
      for (const { media, file } of shared) {
        this.p2p.share(media.id, file.file);
        this.localFiles.remember(media.id, file);
      }

      console.debug('[P2pShare] Dossier partagé en direct', chosen.folder, shared.length);
      this.folderResult.set(
        this.t('p2p.folderDone', { folder: chosen.folder, shared: shared.length, added: added.length }),
      );
      if (unreadable.length > 0) {
        this.folderProblems.set([this.t('local.folderUnreadable', { files: unreadable.join(', ') })]);
      }
      if (added.length > 0) this.shared.emit(added[0]);
    } catch (error) {
      console.error('[P2pShare] Dossier impossible à partager', error);
      const message: unknown = error instanceof HttpErrorResponse ? error.error?.message : null;
      this.folderError.set(typeof message === 'string' ? message : this.t('p2p.folderFailed'));
    } finally {
      this.folderBusy.set(false);
      this.folderProgress.set(null);
      input.value = '';
    }
  }

  share(): void {
    const file = this.file();
    const info = this.info();
    if (!file || !info || this.sending()) return;
    this.sending.set(true);
    this.error.set('');
    this.media
      .declareP2p({
        title: this.title.value.trim() || file.name,
        duration: info.duration,
        kind: info.kind,
        originalName: file.name,
        mimeType: file.type,
        size: file.size,
      })
      .subscribe({
        next: (media) => {
          // Le fichier reste ici : c'est cette page qui le diffusera aux autres.
          this.p2p.share(media.id, file);
          this.localFiles.remember(media.id, { file, info });
          this.sending.set(false);
          this.success.set(this.t('p2p.success', { title: media.title }));
          this.title.setValue('');
          this.file.set(null);
          this.info.set(null);
          const input = this.fileInput()?.nativeElement;
          if (input) input.value = '';
          this.shared.emit(media);
        },
        error: (error: HttpErrorResponse) => {
          console.error('[P2pShare] Partage impossible', error.status);
          this.sending.set(false);
          const message: unknown = error.error?.message;
          this.error.set(typeof message === 'string' ? message : this.t('p2p.failed'));
        },
      });
  }
}
