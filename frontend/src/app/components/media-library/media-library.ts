import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { HttpErrorResponse, HttpEventType } from '@angular/common/http';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { UploadState } from '../../shared/models/upload-state.model';
import { MediaService } from '../../shared/services/media.service';
import { VideoConverterService } from '../../shared/services/video-converter.service';
import { I18nService } from '../../shared/i18n/i18n.service';
import { IconComponent } from '../../shared/icons/icon';
import { formatSize } from '../../shared/ui/format';
import { AuthService } from '../../shared/services/auth.service';
import { LibraryService } from '../../shared/services/library.service';
import { AccountTabComponent } from '../account-tab/account-tab';
import { LocalMediaComponent } from '../local-media/local-media';
import { P2pShareComponent } from '../p2p-share/p2p-share';
import { readFolder } from '../../shared/local-media/local-folder';
import { filter, firstValueFrom, tap } from 'rxjs';
import {
  RECOMMENDED_CONVERSION_INPUT_SIZE,
  fileExtension,
  needsConversion,
} from '../../shared/video/video-conversion';

/**
 * Formats audio et vidéo acceptés par le backend (voir backend/src/config.js, la variable
 * `ALLOWED_MIME_TYPES`). Dupliquer cette liste côté frontend permet d'afficher une erreur
 * immédiate, mais ne remplace jamais la vérification faite par le serveur :
 * un client malveillant peut toujours envoyer une requête directement à l'API
 * sans passer par ce formulaire.
 */
const ACCEPTED_MIME_TYPES = new Set([
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/mp4',
  'audio/x-m4a',
  'video/mp4',
  'video/webm',
  'video/ogg',
]);

/** Certains navigateurs ne renseignent pas `file.type` pour le m4a/wav : on
 * retombe alors sur l'extension du nom de fichier. */
const ACCEPTED_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.mp4', '.webm', '.ogv']);

/**
 * Pas de limite de taille, seulement un avertissement : le stockage gratuit
 * (Backblaze B2) permet 1 Go de téléchargement par jour pour tout le monde, et
 * chaque participant télécharge le fichier entier.
 */
const LARGE_FILE_WARNING_SIZE = 1024 * 1024 * 1024;

/** Onglets « Ajouter un média » ; « Mon compte » n'existe qu'avec un compte. */
type AddTab = 'upload' | 'local' | 'p2p' | 'account';

/**
 * Ajouter un média au salon : envoi (upload), fichier local, partage direct,
 * et la médiathèque personnelle quand on a un compte. Les médias du salon
 * sont affichés par l'arborescence (MediaTreeComponent).
 */
@Component({
  selector: 'app-media-library',
  imports: [ReactiveFormsModule, LocalMediaComponent, P2pShareComponent, AccountTabComponent, IconComponent],
  templateUrl: './media-library.html',
  styleUrl: './media-library.css',
})
export class MediaLibraryComponent {
  private readonly service = inject(MediaService);
  private readonly converter = inject(VideoConverterService);
  private readonly library = inject(LibraryService);
  /** Compte connecté : onglet « Mon compte » et case « Garder ». */
  readonly user = inject(AuthService).user;
  readonly signedIn = computed(() => this.user() !== null);
  /** Envoi gardé aussi dans la bibliothèque perso (compte connecté seulement). */
  readonly keep = new FormControl(false, { nonNullable: true });
  private readonly accountTab = viewChild(AccountTabComponent);
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly server = this.i18n.server;

  // --- Formulaire d'upload ---------------------------------------------------
  readonly title = new FormControl('', { nonNullable: true });
  readonly fileError = signal('');
  /** Avertissement non bloquant sur le fichier choisi (l'envoi reste possible). */
  readonly fileWarning = signal('');
  readonly uploadState = signal<UploadState>({ status: 'idle' });
  file?: File;
  private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');

  // Valeurs dérivées de `uploadState` pour garder le template simple.
  readonly converting = computed(() => this.uploadState().status === 'converting');
  readonly uploading = computed(() => this.uploadState().status === 'uploading');
  /** Conversion ou envoi en cours : le formulaire est verrouillé. */
  readonly busy = computed(() => this.converting() || this.uploading());
  readonly uploadPercent = computed(() => {
    const state = this.uploadState();
    return state.status === 'uploading' || state.status === 'converting' ? state.percent : null;
  });
  readonly uploadError = computed(() => {
    const state = this.uploadState();
    return state.status === 'error' ? state.message : '';
  });
  readonly uploadSuccess = computed(() => {
    const state = this.uploadState();
    return state.status === 'success' ? this.t('upload.success', { title: state.title }) : '';
  });

  choose(event: Event): void {
    const input = event.target as HTMLInputElement;
    const selected = input.files?.[0];
    this.uploadState.set({ status: 'idle' });
    this.fileWarning.set('');

    if (!selected) {
      this.file = undefined;
      this.fileError.set('');
      return;
    }

    const validationError = this.validateFile(selected);
    if (validationError) {
      console.warn('[MediaLibrary] Fichier rejeté côté frontend', validationError);
      this.file = undefined;
      this.fileError.set(validationError);
      input.value = '';
      return;
    }

    this.file = selected;
    this.fileError.set('');
    this.fileWarning.set(this.warnAbout(selected));
    console.debug('[MediaLibrary] Fichier sélectionné', this.file.name);
    // Choisir le fichier suffit : l'envoi (et la conversion éventuelle) commence aussitôt.
    this.upload();
  }

  /**
   * Vérification frontend "meilleur effort" : elle améliore l'expérience en
   * évitant un aller-retour réseau inutile, mais le backend refait toujours
   * les mêmes contrôles (voir `fileFilter` et `limits.fileSize` dans
   * backend/src/middleware/upload.js) car le frontend peut être contourné.
   */
  private validateFile(file: File): string | null {
    // MOV/AVI/MKV : converti en MP4 avant l'envoi. Aucune taille n'est
    // interdite : les gros fichiers donnent seulement un avertissement (warnAbout).
    if (needsConversion(file)) return null;

    const typeKnown = ACCEPTED_MIME_TYPES.has(file.type);
    const extensionKnown = ACCEPTED_EXTENSIONS.has(fileExtension(file.name));

    if (!typeKnown && !extensionKnown) {
      return this.t('upload.unsupported');
    }
    return null;
  }

  /** Recommandations, pas des interdictions : l'utilisateur décide d'essayer. */
  private warnAbout(file: File): string {
    const warnings: string[] = [];
    const size = this.formatSize(file.size);
    if (needsConversion(file) && file.size > RECOMMENDED_CONVERSION_INPUT_SIZE) {
      warnings.push(this.t('upload.warnConversion', { size }));
    }
    if (file.size >= LARGE_FILE_WARNING_SIZE) {
      warnings.push(this.t('upload.warnLarge', { size }));
    }
    return warnings.join(' ');
  }

  // --- Upload ----------------------------------------------------------

  /**
   * Flux : formulaire -> MediaService.upload -> HttpClient.post (observe:
   * 'events', reportProgress: true). Le flux émet plusieurs événements : des
   * `UploadProgress` pendant l'envoi (loaded / total), puis un unique
   * `Response` avec la piste créée. Les autres types (Sent, ResponseHeader…)
   * sont ignorés.
   */
  upload(): void {
    // Empêche les doubles soumissions si l'utilisateur reclique pendant l'envoi.
    if (!this.file || this.busy()) return;

    const file = this.file;
    const title = this.title.value || file.name;
    this.title.disable();

    if (needsConversion(file)) {
      void this.convertThenSend(file, title);
    } else {
      this.send(file, title);
    }
  }

  /**
   * MOV/AVI/MKV : conversion en MP4 dans le navigateur (FFmpeg WebAssembly,
   * chargé seulement maintenant), puis envoi normal du fichier converti.
   */
  private async convertThenSend(file: File, title: string): Promise<void> {
    this.uploadState.set({ status: 'converting', percent: null });
    let converted: File;
    try {
      converted = await this.converter.toMp4(file, (percent) =>
        this.uploadState.set({ status: 'converting', percent }),
      );
    } catch (error) {
      console.error('[MediaLibrary] Conversion impossible', error);
      this.title.enable();
      this.uploadState.set({
        status: 'error',
        message: this.t('upload.conversionFailed'),
      });
      return;
    }

    console.debug('[MediaLibrary] Vidéo convertie', file.size, '->', converted.size);
    this.send(converted, title);
  }

  private send(file: File, title: string): void {
    this.uploadState.set({ status: 'uploading', percent: 0 });
    if (this.keep.value && this.user()) {
      this.sendToLibrary(file, title);
      return;
    }

    this.service.upload(file, title).subscribe({
      next: (event) => {
        if (event.type === HttpEventType.UploadProgress) {
          const percent = event.total ? Math.round((100 * event.loaded) / event.total) : null;
          this.uploadState.set({ status: 'uploading', percent });
          return;
        }
        if (event.type !== HttpEventType.Response || !event.body) return;

        const track = event.body;
        console.debug('[MediaLibrary] Piste envoyée', track.id);
        this.title.enable();
        this.title.setValue('');
        this.file = undefined;
        this.fileWarning.set('');
        // `file = undefined` ne vide pas le champ natif : on le réinitialise aussi.
        const input = this.fileInput()?.nativeElement;
        if (input) input.value = '';
        // L'arborescence se met à jour d'elle-même (événement « media:changed »).
        this.uploadState.set({ status: 'success', title: track.title });
      },
      error: (error: HttpErrorResponse) => {
        console.error('[MediaLibrary] Envoi impossible', error.status);
        this.title.enable();
        this.uploadState.set({
          status: 'error',
          message: this.extractErrorMessage(error, this.t('upload.failed')),
        });
      },
    });
  }
  /**
   * « Garder aussi dans ma bibliothèque » : le fichier va dans la bibliothèque
   * du compte, puis il est ajouté au salon sans être renvoyé. Supprimer le
   * salon ne le supprimera pas.
   */
  private sendToLibrary(file: File, title: string): void {
    const failed = (error: HttpErrorResponse) => {
      console.error('[MediaLibrary] Envoi dans la bibliothèque impossible', error.status);
      this.title.enable();
      this.uploadState.set({ status: 'error', message: this.extractErrorMessage(error, this.t('upload.failed')) });
    };
    this.library.upload(file, title).subscribe({
      next: (event) => {
        if (event.type === HttpEventType.UploadProgress) {
          const percent = event.total ? Math.round((100 * event.loaded) / event.total) : null;
          this.uploadState.set({ status: 'uploading', percent });
          return;
        }
        if (event.type !== HttpEventType.Response || !event.body) return;
        this.library.addToRoom(event.body.id).subscribe({
          next: (media) => {
            console.debug('[MediaLibrary] Gardé dans la bibliothèque et ajouté au salon', media.id);
            this.title.enable();
            this.title.setValue('');
            this.file = undefined;
            this.fileWarning.set('');
            const input = this.fileInput()?.nativeElement;
            if (input) input.value = '';
            this.uploadState.set({ status: 'success', title: media.title });
            this.accountTab()?.load(); // l'onglet « Mon compte » montre le nouvel élément
          },
          error: failed,
        });
      },
      error: failed,
    });
  }


  // --- Envoi d'un dossier entier ------------------------------------------------

  /** Dossier choisi pour l'envoi : fichiers acceptés, taille totale, fichiers ignorés. */
  readonly folderPlan = signal<{ folder: string; files: File[]; size: number; skipped: string[] } | null>(null);
  readonly folderProgress = signal<{ done: number; total: number; name: string } | null>(null);
  readonly folderMessage = signal('');
  readonly folderError = signal('');
  private readonly folderInput = viewChild<ElementRef<HTMLInputElement>>('folderInput');

  async chooseUploadFolder(event: Event): Promise<void> {
    const chosen = readFolder(Array.from((event.target as HTMLInputElement).files ?? []));
    this.folderMessage.set('');
    this.folderError.set('');
    if (!chosen) {
      this.folderPlan.set(null);
      return;
    }
    const files = chosen.files.filter((entry) => this.validateFile(entry.file) === null).map((entry) => entry.file);
    const skipped = chosen.files.filter((entry) => this.validateFile(entry.file) !== null).map((entry) => entry.path);
    if (files.length === 0) {
      // Rien à envoyer : le dire (au lieu d'afficher « 0 fichier(s) »), et laisser rechoisir le même dossier.
      this.folderPlan.set(null);
      this.folderError.set(
        skipped.length > 0
          ? this.t('upload.folderNothingSendable', { files: skipped.join(', ') })
          : this.t('local.folderEmpty'),
      );
      (event.target as HTMLInputElement).value = '';
      return;
    }
    this.folderPlan.set({
      folder: chosen.folder,
      files,
      size: files.reduce((total, file) => total + file.size, 0),
      skipped,
    });
    // Choisir le dossier suffit : ses fichiers partent aussitôt, un par un.
    if (files.length > 0) await this.uploadFolder();
  }

  /**
   * Envoie les fichiers du dossier un par un, comme des envois ordinaires
   * (conversion MOV/AVI/MKV comprise), avec le nom du dossier. Pas de limite
   * de nombre : si le stockage gratuit est plein (507), l'envoi s'arrête et
   * le message du serveur explique pourquoi.
   */
  async uploadFolder(): Promise<void> {
    const plan = this.folderPlan();
    if (!plan || plan.files.length === 0 || this.busy()) return;
    this.folderMessage.set('');
    this.folderError.set('');
    this.title.disable();

    let done = 0;
    try {
      for (const file of plan.files) {
        this.folderProgress.set({ done, total: plan.files.length, name: file.name });
        let toSend = file;
        if (needsConversion(file)) {
          this.uploadState.set({ status: 'converting', percent: null });
          toSend = await this.converter.toMp4(file, (percent) => this.uploadState.set({ status: 'converting', percent }));
        }
        await this.uploadOne(toSend, file.name, plan.folder);
        done += 1;
      }
      this.folderMessage.set(this.t('upload.folderDone', { folder: plan.folder, count: done }));
    } catch (error) {
      console.error('[MediaLibrary] Envoi du dossier arrêté', error);
      const reason =
        error instanceof HttpErrorResponse
          ? this.server(this.extractErrorMessage(error, this.t('upload.failed')))
          : this.t('upload.conversionFailed');
      this.folderError.set(this.t('upload.folderStopped', { done, reason }));
    } finally {
      this.folderProgress.set(null);
      this.uploadState.set({ status: 'idle' });
      this.title.enable();
      this.folderPlan.set(null);
      const input = this.folderInput()?.nativeElement;
      if (input) input.value = '';
    }
  }

  /** Un envoi, sous forme de promesse, avec la même barre de progression que l'envoi simple. */
  private uploadOne(file: File, title: string, folder: string): Promise<unknown> {
    this.uploadState.set({ status: 'uploading', percent: 0 });
    return firstValueFrom(
      this.service.upload(file, title, folder).pipe(
        tap((event) => {
          if (event.type === HttpEventType.UploadProgress) {
            const percent = event.total ? Math.round((100 * event.loaded) / event.total) : null;
            this.uploadState.set({ status: 'uploading', percent });
          }
        }),
        filter((event) => event.type === HttpEventType.Response),
      ),
    );
  }

  // --- Onglets « ajouter un média » ------------------------------------------------
  readonly tabs = computed(() => [
    { id: 'upload' as const, label: 'library.tabUpload' as const },
    { id: 'local' as const, label: 'library.tabLocal' as const },
    { id: 'p2p' as const, label: 'library.tabP2p' as const },
    ...(this.signedIn() ? [{ id: 'account' as const, label: 'library.tabAccount' as const }] : []),
  ]);
  readonly tab = signal<AddTab>('upload');
  /** Onglet affiché : « Mon compte » disparaît à la déconnexion. */
  readonly activeTab = computed<AddTab>(() => (this.tab() === 'account' && !this.signedIn() ? 'upload' : this.tab()));

  // --- Formatage pour l'affichage ----------------------------------------

  formatSize(bytes: number): string {
    return formatSize(bytes, this.t);
  }

  private extractErrorMessage(error: HttpErrorResponse, fallback: string): string {
    const serverMessage = error?.error?.message;
    return typeof serverMessage === 'string' && serverMessage.length > 0 ? serverMessage : fallback;
  }
}
