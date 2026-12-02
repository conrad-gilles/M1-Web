import { firstValueFrom } from 'rxjs';
import {
  CUSTOM_ELEMENTS_SCHEMA,
  Component,
  ElementRef,
  OnDestroy,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { ChatComponent } from '../chat/chat';
import { IconComponent } from '../../shared/icons/icon';
import { ChatMessage } from '../../shared/models/chat-message.model';
import { Media } from '../../shared/models/media.model';
import { PlaybackState } from '../../shared/models/playback-state.model';
import { MediaService } from '../../shared/services/media.service';
import { ChosenFile, LocalFilesService } from '../../shared/services/local-files.service';
import { formatDuration, sameDuration } from '../../shared/local-media/local-media';
import { readFolder } from '../../shared/local-media/local-folder';
import { P2pService } from '../../shared/p2p/p2p.service';
import { P2pError } from '../../shared/p2p/p2p-transfer';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { I18nService } from '../../shared/i18n/i18n.service';
import { TranslationKey } from '../../shared/i18n/translations';
import { SyncService } from '../../shared/services/sync.service';
import { driftCorrection, expectedPosition, formatTime } from '../../shared/sync/sync-math';

/** Période de la boucle de surveillance du lecteur. */
const TICK_MS = 250;
/** La dérive est corrigée environ une fois par seconde. */
const CORRECTION_INTERVAL_MS = 1000;
/** Un blocage plus court que cela n'est pas signalé au salon. */
const BUFFERING_REPORT_DELAY_MS = 500;
/**
 * Après un blocage signalé, le salon ne repart qu'avec cette avance en mémoire
 * (secondes) : sinon, sur une connexion juste assez rapide, il repartirait avec
 * une fraction de seconde et se rebloquerait aussitôt (lecture hachée).
 */
export const REBUFFER_AHEAD_SECONDS = 8;
/** Blocages rapprochés (moins d'une minute) : l'avance demandée double, jusqu'à ce plafond. */
export const REBUFFER_AHEAD_MAX_SECONDS = 30;
const REBUFFER_STREAK_MS = 60_000;
/**
 * Au plus ce temps après le signalement, si la lecture est possible : le
 * serveur cesse d'attendre à 45 s (BUFFER_TIMEOUT_MS), il faut repartir avant.
 */
export const REBUFFER_MAX_WAIT_MS = 40_000;
/** HTMLMediaElement.NETWORK_IDLE : le navigateur a cessé de télécharger (il juge en avoir assez). */
const NETWORK_IDLE = 1;
/** Partage direct : qualité choisie par ce spectateur, retenue d'une visite à l'autre. */
const P2P_QUALITY_KEY = 'sharing_platform_p2p_quality';
export type P2pQuality = 'original' | 'adaptive';

function readP2pQuality(): P2pQuality {
  try {
    return localStorage.getItem(P2P_QUALITY_KEY) === 'adaptive' ? 'adaptive' : 'original';
  } catch {
    return 'original';
  }
}
/** En pause, on recale le lecteur au-delà de cet écart (secondes). */
const PAUSED_TOLERANCE = 0.05;
/** HTMLMediaElement.HAVE_METADATA : durée connue, déplacement possible. */
const HAVE_METADATA = 1;
/** HTMLMediaElement.HAVE_FUTURE_DATA : assez de données pour continuer à lire. */
const HAVE_FUTURE_DATA = 3;
/** Barre de temps glissée : position envoyée au salon après ce délai sans mouvement. */
const SCRUB_SETTLE_MS = 250;
/** Boutons ±10 s, et touches J / L. */
const SKIP_SECONDS = 10;
/** Flèches gauche / droite. */
const ARROW_SKIP_SECONDS = 5;
/** Flèches haut / bas : volume (local) par pas de 5 %. */
const VOLUME_STEP = 0.05;
/** Explication affichée selon la raison de l'échec d'un partage direct. */
const P2P_ERRORS: Record<P2pError['code'], TranslationKey> = {
  offline: 'player.p2pOffline',
  failed: 'player.p2pFailed',
  insecure: 'player.p2pInsecure',
  'bad-range': 'player.p2pFailed',
  'not-shared': 'player.p2pNotShared',
  closed: 'player.p2pInterrupted',
};

/** Durée d'affichage d'un message de la discussion par-dessus la vidéo en plein écran. */
const CHAT_TOAST_MS = 6000;
/** Messages affichés en même temps par-dessus la vidéo, au plus. */
const CHAT_TOASTS = 3;

/** En plein écran, les contrôles se cachent après ce délai sans mouvement (pendant la lecture). */
const CONTROLS_IDLE_MS = 3000;
/** Un clic sur l'image attend ce délai : un double-clic (plein écran) ne doit pas lancer la lecture. */
const CLICK_DELAY_MS = 250;
/** Pendant un chargement attendu par le salon, « prêt » est renvoyé au plus à ce rythme. */
const READY_RESEND_MS = 1000;

/** Un saut natif à moins de cet écart de la position du salon n'est pas une demande de saut. */
const NATIVE_SEEK_THRESHOLD = 0.5;
/**
 * Les contrôles natifs envoient parfois plusieurs événements pour un seul
 * geste (Firefox met en pause puis relance pendant qu'on fait glisser la
 * barre). On attend la fin du geste et on n'envoie au salon que le résultat.
 */
const NATIVE_SETTLE_MS = 250;
/** Un saut fait par le lecteur lui-même est reconnu à sa cible, pendant ce délai. */
const SELF_SEEK_MEMORY_MS = 3000;

/**
 * Message à afficher selon le statut HTTP de l'URL du média. 403 : c'est
 * ainsi que Backblaze B2 refuse un téléchargement une fois le quota gratuit
 * du jour épuisé (download_cap_exceeded).
 */
export function mediaErrorMessage(status: number): TranslationKey {
  if (status === 403) return 'player.errorQuota';
  if (status === 401) return 'player.errorExpired';
  if (status === 404) return 'player.errorMissing';
  return 'player.errorDefault';
}

/**
 * Synchronized player of a room.
 *
 * Les contrôles du composant (les seuls affichés, aussi en plein écran), le
 * clavier et les touches multimédia envoient des commandes au serveur ; le
 * lecteur n'applique que l'état partagé reçu en retour. Ainsi tout le monde suit la
 * même ligne de temps. Les événements play/pause/seeked déclenchés par
 * l'application d'un état ne repartent pas comme de nouvelles commandes (pas
 * de boucle d'écho) : le lecteur marque ses propres actions sur l'élément,
 * et seules les autres comptent comme actions de l'utilisateur (voir
 * « Contrôles natifs du navigateur » plus bas).
 */
@Component({
  selector: 'app-sync-player',
  imports: [ChatComponent, IconComponent],
  // Commandes Media Chrome (<media-play-button>…), enregistrées dans main.ts.
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  templateUrl: './sync-player.html',
  styleUrl: './sync-player.css',
})
export class SyncPlayerComponent implements OnDestroy {
  private readonly sync = inject(SyncService);
  private readonly mediaService = inject(MediaService);
  private readonly localFiles = inject(LocalFilesService);
  private readonly p2p = inject(P2pService);
  private readonly session = inject(RoomSessionService).session;
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly server = this.i18n.server;

  /** Émis quand le média chargé dans le lecteur change (null : lecteur vide). */
  readonly mediaChange = output<Media | null>();

  readonly state = this.sync.playback;
  readonly waitingFor = this.sync.waitingFor;
  readonly online = this.sync.online;

  readonly media = signal<Media | null>(null);
  readonly url = signal('');
  readonly error = signal('');
  readonly commandError = signal('');
  /** Le navigateur exige un clic avant de lire du son (règle d'autoplay). */
  readonly needsGesture = signal(false);
  readonly position = signal(0);
  readonly duration = signal(0);
  /** Écart mesuré avec la position attendue, en secondes (positif : en retard). */
  readonly drift = signal<number | null>(null);
  readonly buffering = signal(false);
  /** Position visée pendant que l'utilisateur déplace le curseur. */
  readonly scrubPosition = signal<number | null>(null);
  readonly volume = signal(1);
  readonly muted = signal(false);
  /** Icône du bouton son (Media Chrome) : off, low, medium ou high. */
  readonly volumeLevel = computed(() => {
    const volume = this.volume();
    if (this.muted() || volume === 0) return 'off';
    return volume < 0.5 ? 'low' : volume < 0.75 ? 'medium' : 'high';
  });

  // --- Média local : chaque participant choisit sa propre copie ---------------
  /** Nature du fichier local choisi (une copie vidéo d'un média audio reste une vidéo). */
  readonly localKind = signal<'audio' | 'video' | null>(null);
  readonly localError = signal('');
  readonly checkingLocal = signal(false);
  /**
   * Partage direct (P2P) : connexion au participant qui partage en cours, ou
   * fichier à choisir de nouveau par celui qui le partage (page rechargée).
   */
  readonly p2pStatus = signal<'idle' | 'connecting' | 'reshare'>('idle');
  /**
   * Partage direct, côté spectateur : « originale » lit le fichier lui-même
   * (mis en mémoire tampon) ; « adaptée » reçoit ce que joue le lecteur de
   * celui qui partage, comme un appel vidéo (la résolution suit le débit).
   * Dans les deux cas, les commandes pilotent tout le salon.
   */
  readonly p2pQuality = signal<P2pQuality>(readP2pQuality());
  /** Diffusion reçue (qualité adaptée) : affichée à la place d'une URL. */
  readonly liveStream = signal<MediaStream | null>(null);
  /** Ce participant regarde un partage direct d'un autre (le choix de qualité le concerne). */
  readonly isP2pViewer = computed(() => {
    const media = this.media();
    return media?.source === 'p2p' && media.owner?.id !== this.session()?.participant.id;
  });
  /** Pendant un blocage d'un partage direct : débit reçu et débit de la vidéo (Mbit/s). */
  readonly p2pSpeed = signal<{ received: number; needed: number } | null>(null);
  /** Média local (ou partage à rechoisir) pour lequel ce participant n'a pas encore choisi de fichier. */
  readonly needsLocalFile = computed(
    () =>
      !this.url() &&
      (this.media()?.source === 'local' || (this.media()?.source === 'p2p' && this.p2pStatus() === 'reshare')),
  );
  readonly playerKind = computed(() => this.localKind() ?? this.media()?.kind ?? 'audio');

  readonly paused = computed(() => this.state()?.paused ?? true);
  readonly shownPosition = computed(() => this.scrubPosition() ?? this.position());
  readonly waitingNames = computed(() => this.waitingFor().map((participant) => participant.name).join(', '));
  readonly syncLabel = computed(() => {
    const t = this.t;
    if (!this.online()) return t('player.reconnecting');
    if (this.needsGesture()) return t('player.waitingClick');
    if (this.buffering()) return t('player.buffering');
    const drift = this.drift();
    if (this.paused() || drift === null) return t('player.synced');
    return Math.abs(drift) < 0.1
      ? t('player.syncedDrift', { drift: Math.abs(drift).toFixed(2) })
      : t('player.catchingUp');
  });

  private readonly player = viewChild<ElementRef<HTMLMediaElement>>('player');
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');

  // --- Plein écran et discussion par-dessus la vidéo ------------------------------
  /** Le cadre de la vidéo est en plein écran (avec les messages par-dessus). */
  readonly fullscreenActive = signal(false);
  /** Messages reçus pendant le plein écran, affichés quelques secondes. */
  readonly chatToasts = signal<ChatMessage[]>([]);
  /** En plein écran, la discussion est affichée à droite de la vidéo (masquable). */
  readonly chatOpen = signal(true);
  /** Plein écran sans mouvement depuis 3 s : les contrôles sont cachés (pendant la lecture). */
  readonly controlsIdle = signal(false);
  private idleTimer?: ReturnType<typeof setTimeout>;
  private clickTimer?: ReturnType<typeof setTimeout>;
  /** Dernier « prêt » envoyé pendant un chargement attendu par le salon. */
  private readySentAt = 0;
  private readonly toastTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly onFullscreenChange = () => this.fullscreenChanged();
  private readonly timer = setInterval(() => this.tick(), TICK_MS);

  /** Identifiant du média demandé en dernier, pour ignorer une réponse périmée. */
  private requestedId: string | null = null;
  // Actions du lecteur lui-même sur l'élément : leurs événements ne sont pas
  // des actions de l'utilisateur (voir « Contrôles natifs du navigateur »).
  private selfPlay = false;
  private selfPause = false;
  private selfSeek: { target: number; at: number } | null = null;
  private nativeTimer?: ReturnType<typeof setTimeout>;
  /**
   * Après une commande venue des contrôles natifs, la boucle de surveillance
   * laisse le lecteur tel que l'utilisateur l'a mis jusqu'à la réponse du
   * salon (1 s au plus), au lieu de le remettre brièvement dans l'ancien état.
   */
  private nativeCommandUntil = 0;
  /** URL `blob:` du fichier local en lecture, à libérer au changement de média. */
  private objectUrl: string | null = null;
  /** Vrai pendant un rattrapage par la vitesse (voir driftCorrection). */
  private correcting = false;
  private lastCorrectionAt = 0;
  private scrubTimer?: ReturnType<typeof setTimeout>;
  private stalledSince: number | null = null;
  private bufferingReported = false;
  /** Avance demandée avant de repartir après un blocage (secondes). */
  private rebufferAhead = REBUFFER_AHEAD_SECONDS;
  /** Fin du dernier blocage signalé (pour repérer les blocages rapprochés). */
  private lastBufferEndAt = 0;
  /** Moment du signalement du blocage au salon. */
  private reportedAt = 0;

  constructor() {
    // Le média du salon change : on demande une URL de lecture pour le nouveau.
    effect(() => {
      const mediaId = this.state()?.mediaId ?? null;
      untracked(() => this.loadMedia(mediaId));
    });

    this.installDebugHook();

    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    document.addEventListener('dblclick', this.onDocumentDoubleClick, true);
    // Raccourcis clavier partout sur la page du salon (hors saisie) : voir onKey.
    document.addEventListener('keydown', this.onDocumentKey);
    // Discussion : chaque message qui arrive pendant le plein écran apparaît
    // par-dessus la vidéo (jamais l'historique, ni ceux d'avant le plein écran).
    this.sync.chatMessage$.pipe(takeUntilDestroyed()).subscribe((message) => this.showMessage(message));

    // Un fichier ou un dossier vient d'être retenu (carte « Synchroniser ») :
    // si le lecteur attendait la copie de ce participant, il la cherche.
    effect(() => {
      this.localFiles.changes();
      untracked(() => {
        const media = this.media();
        if (media && this.needsLocalFile() && !this.checkingLocal()) this.findLocalCopy(media);
      });
    });

    // Un nouvel état arrive, ou le lecteur vient d'être créé : on l'applique.
    effect(() => {
      this.state();
      this.player();
      untracked(() => {
        // La réponse du salon est là : la boucle de surveillance reprend la main.
        this.nativeCommandUntil = 0;
        this.apply();
      });
    });

    // Qualité adaptée : le flux reçu est donné à l'élément (srcObject, pas d'URL).
    effect(() => {
      const stream = this.liveStream();
      const element = this.player()?.nativeElement;
      if (element && element.srcObject !== stream) element.srcObject = stream;
    });

    // Après une reconnexion, le serveur a oublié nos signalements de buffering.
    effect(() => {
      if (this.online()) untracked(() => this.resetBuffering());
    });
  }

  /**
   * Aide aux tests de bout en bout, active seulement si localStorage contient
   * `sharing_platform_debug=1` : décale le lecteur comme le ferait une vraie
   * dérive (réseau lent, appareil chargé), sans que ce soit pris pour un saut
   * demandé par l'utilisateur.
   */
  private installDebugHook(): void {
    try {
      if (localStorage.getItem('sharing_platform_debug') !== '1') return;
    } catch {
      return;
    }
    (window as unknown as { __syncPlayer?: unknown }).__syncPlayer = {
      drift: (seconds: number) => {
        const element = this.player()?.nativeElement;
        if (element) this.selfSeekElement(element, Math.max(0, element.currentTime + seconds));
      },
    };
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
    clearTimeout(this.nativeTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.clickTimer);
    clearTimeout(this.scrubTimer);
    this.toastTimers.forEach(clearTimeout);
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    document.removeEventListener('dblclick', this.onDocumentDoubleClick, true);
    document.removeEventListener('keydown', this.onDocumentKey);
    this.releaseLocalFile();
  }

  // --- Média local --------------------------------------------------------------

  /**
   * Le participant choisit sa copie du média local. Elle est acceptée si sa
   * durée est celle du média du salon (à 1 s près) ; le nom et le format
   * peuvent différer. Rien n'est envoyé : le lecteur lit le fichier sur place.
   */
  async chooseLocalFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    const media = this.media();
    if (!file || !media || !this.needsLocalFile()) return;

    this.localError.set('');
    this.checkingLocal.set(true);
    try {
      const info = await this.localFiles.probe(file);
      if (this.media()?.id !== media.id) return; // le salon a changé de média entre-temps
      if (!sameDuration(media.duration ?? 0, info.duration)) {
        console.warn('[SyncPlayer] Fichier local refusé : durée différente', info.duration, media.duration);
        this.localError.set(
          this.t('local.mismatch', {
            actual: formatDuration(info.duration),
            expected: formatDuration(media.duration ?? 0),
          }),
        );
        input.value = '';
        return;
      }
      const chosen = { file, info };
      this.localFiles.remember(media.id, chosen);
      // Celui qui partage en direct rechoisit son fichier : il le diffuse de nouveau.
      if (media.source === 'p2p') {
        this.p2p.share(media.id, file);
        this.p2pStatus.set('idle');
      }
      this.useLocalFile(chosen);
    } catch (error) {
      console.warn('[SyncPlayer] Fichier local illisible', error);
      this.localError.set(this.t('player.localUnreadable'));
      input.value = '';
    } finally {
      this.checkingLocal.set(false);
    }
  }

  /**
   * Partage direct : celui qui partage lit son propre fichier ; les autres
   * ouvrent une connexion directe et lisent le flux servi par le service worker.
   */
  private startP2p(media: Media): void {
    const name = media.owner?.name ?? '';
    if (media.owner?.id === this.session()?.participant.id) {
      const file = this.p2p.sharedFile(media.id);
      if (file) this.useLocalFile({ file, info: { duration: media.duration ?? 0, kind: media.kind } });
      else if (media.folder && this.localFiles.hasFolder(media.folder)) void this.lookInFolder(media);
      else this.p2pStatus.set('reshare');
      return;
    }

    if (this.p2pQuality() === 'adaptive') return this.startLive(media);

    this.p2pStatus.set('connecting');
    this.p2p
      .prepare(media)
      .then((url) => {
        // Le salon a changé de média, ou le spectateur de qualité, entre-temps.
        if (this.media()?.id !== media.id || this.p2pQuality() !== 'original') return;
        this.p2pStatus.set('idle');
        this.url.set(url);
      })
      .catch((error: unknown) => {
        if (this.media()?.id !== media.id || this.p2pQuality() !== 'original') return;
        this.p2pStatus.set('idle');
        const code = error instanceof P2pError ? error.code : 'failed';
        console.warn('[SyncPlayer] Partage direct indisponible', code);
        // Une connexion ratée est oubliée : « Réessayer » en ouvre une nouvelle.
        if (code !== 'offline' && media.owner) this.p2p.forget(media.owner.id);
        this.error.set(this.t(P2P_ERRORS[code], { name }));
      });
  }

  /** Qualité adaptée : on reçoit ce que joue le lecteur de celui qui partage. */
  private startLive(media: Media): void {
    const name = media.owner?.name ?? '';
    this.p2pStatus.set('connecting');
    this.p2p
      .watchLive(media, () => {
        // Connexion perdue pendant la lecture : « Réessayer » en rouvre une.
        if (this.media()?.id !== media.id || !this.liveStream()) return;
        this.liveStream.set(null);
        this.error.set(this.t('player.p2pInterrupted', { name }));
      })
      .then((stream) => {
        if (this.media()?.id !== media.id || this.p2pQuality() !== 'adaptive') return;
        this.p2pStatus.set('idle');
        this.liveStream.set(stream);
      })
      .catch((error: unknown) => {
        if (this.media()?.id !== media.id || this.p2pQuality() !== 'adaptive') return;
        this.p2pStatus.set('idle');
        const code = error instanceof P2pError ? error.code : 'failed';
        console.warn('[SyncPlayer] Diffusion indisponible', code);
        this.error.set(this.t(P2P_ERRORS[code], { name }));
      });
  }

  /**
   * Le spectateur change de qualité : on quitte le mode en cours (fichier ou
   * diffusion) et on ouvre l'autre ; la lecture reprend où en est le salon.
   */
  setP2pQuality(quality: P2pQuality): void {
    if (quality === this.p2pQuality()) return;
    this.p2pQuality.set(quality);
    try {
      localStorage.setItem(P2P_QUALITY_KEY, quality);
    } catch {
      // stockage indisponible : le choix vaut pour cette page
    }
    const media = this.media();
    if (!media || !this.isP2pViewer()) return;
    console.debug('[SyncPlayer] Qualité du partage direct :', quality);
    this.selfPlay = false;
    this.selfPause = false;
    this.selfSeek = null;
    this.nativeCommandUntil = 0;
    // L'ancien élément va disparaître : on le met nous-mêmes en pause, sinon
    // sa pause (automatique au retrait) passerait pour celle de l'utilisateur.
    const old = this.player()?.nativeElement;
    if (old) this.selfPauseElement(old);
    this.p2p.stopLive();
    this.liveStream.set(null);
    this.url.set('');
    this.error.set('');
    this.resetBuffering();
    this.duration.set(media.duration ?? 0);
    this.startP2p(media);
  }

  /** Copie déjà connue de ce participant : fichier choisi, ou dossier de même nom. */
  private findLocalCopy(media: Media): void {
    const chosen = this.localFiles.get(media.id);
    if (chosen) this.useLocalFile(chosen);
    else if (media.folder && this.localFiles.hasFolder(media.folder)) void this.lookInFolder(media);
  }

  /** Dossier choisi (ici ou dans la carte « Synchroniser ») : le participant choisit son dossier de même nom. */
  async chooseLocalFolder(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const media = this.media();
    const chosen = readFolder(Array.from(input.files ?? []));
    input.value = '';
    if (!chosen || !media?.folder) return;
    this.localError.set('');
    if (chosen.folder !== media.folder) {
      this.localError.set(this.t('player.folderWrongName', { actual: chosen.folder, expected: media.folder }));
      return;
    }
    this.localFiles.rememberFolder(chosen.folder, chosen.files);
    if (media.source === 'p2p') await this.reshareFolder(media.folder);
    await this.lookInFolder(media);
  }

  /**
   * Celui qui partage un dossier en direct le rechoisit (page rechargée) :
   * chaque fichier qu'il partageait est de nouveau disponible pour les autres,
   * pas seulement celui que joue le salon.
   */
  private async reshareFolder(folder: string): Promise<void> {
    const me = this.session()?.participant.id;
    try {
      const items = await firstValueFrom(this.mediaService.folder(folder));
      for (const item of items) {
        if (item.source !== 'p2p' || item.owner?.id !== me || this.p2p.sharedFile(item.id)) continue;
        const found = await this.localFiles.fromFolder(item);
        if (found.status === 'found') this.p2p.share(item.id, found.chosen.file);
      }
    } catch (error) {
      console.warn('[SyncPlayer] Dossier partagé en direct : reprise incomplète', error);
    }
  }

  /** Même chemin, même durée : la copie du dossier est lue, sinon on explique pourquoi. */
  private async lookInFolder(media: Media): Promise<void> {
    this.checkingLocal.set(true);
    try {
      const found = await this.localFiles.fromFolder(media);
      if (this.media()?.id !== media.id) return; // le salon a changé de média entre-temps
      if (found.status === 'found') {
        this.localError.set('');
        if (media.source === 'p2p') {
          this.p2p.share(media.id, found.chosen.file);
          this.p2pStatus.set('idle');
        }
        this.useLocalFile(found.chosen);
      } else if (found.status === 'missing') {
        this.localError.set(this.t('player.folderMissing', { folder: media.folder ?? '', path: media.originalName }));
      } else {
        this.localError.set(
          this.t('local.mismatch', {
            actual: formatDuration(found.duration),
            expected: formatDuration(media.duration ?? 0),
          }),
        );
      }
    } catch (error) {
      console.warn('[SyncPlayer] Copie du dossier illisible', error);
      this.localError.set(this.t('player.localUnreadable'));
    } finally {
      this.checkingLocal.set(false);
    }
  }

  private useLocalFile({ file, info }: ChosenFile): void {
    this.releaseLocalFile();
    this.objectUrl = URL.createObjectURL(file);
    this.localKind.set(info.kind);
    this.url.set(this.objectUrl);
    console.debug('[SyncPlayer] Lecture du fichier local', file.name);
    // Partage direct : ce lecteur est la source de la qualité adaptée.
    const media = this.media();
    if (media?.source === 'p2p') this.p2p.setLiveSource(media.id, () => this.player()?.nativeElement ?? null);
  }

  private releaseLocalFile(): void {
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
  }

  formatDuration = formatDuration;

  // --- Commandes : les boutons parlent au serveur, pas au lecteur -----------

  togglePlay(): void {
    if (this.paused()) this.requestPlay();
    else this.command({ type: 'pause' });
  }

  /**
   * Lecture pour tout le salon. Si le média est fini, on repart du début : sinon
   * le salon « lirait » à la fin du fichier, le lecteur resterait arrêté et le
   * bouton Lecture semblerait ne rien faire.
   */
  private requestPlay(): void {
    const state = this.state();
    const duration = this.duration();
    if (state && duration > 0 && expectedPosition(state, this.sync.serverNow()) >= duration - 0.05) this.seekTo(0);
    this.command({ type: 'play' });
  }

  skip(seconds: number): void {
    const state = this.state();
    if (!state) return;
    this.seekTo(expectedPosition(state, this.sync.serverNow()) + seconds);
  }

  // --- Demandes des commandes Media Chrome -------------------------------------
  // Les composants ne touchent jamais au <video> : chaque demande devient une
  // commande pour tout le salon (lecture, pause, déplacement) ou un réglage
  // local (volume, plein écran).

  onPlayRequest(): void {
    if (this.online() && this.paused()) this.requestPlay();
  }

  onPauseRequest(): void {
    if (this.online() && !this.paused()) this.command({ type: 'pause' });
  }

  /**
   * Déplacement demandé : ±10 s aussitôt ; la barre de temps envoie une
   * demande à chaque mouvement pendant qu'on la fait glisser, on n'envoie donc
   * au salon que la dernière position (la barre la montre déjà).
   */
  onSeekRequest(event: Event): void {
    const position = Number((event as CustomEvent<number>).detail);
    if (!this.online() || !Number.isFinite(position)) return;
    clearTimeout(this.scrubTimer);
    if ((event.target as Element | null)?.tagName !== 'MEDIA-TIME-RANGE') return this.seekTo(position);
    this.scrubPosition.set(this.clamp(position));
    this.scrubTimer = setTimeout(() => {
      this.scrubPosition.set(null);
      this.seekTo(position);
    }, SCRUB_SETTLE_MS);
  }

  onVolumeRequest(event: Event): void {
    const volume = Number((event as CustomEvent<number>).detail);
    if (!Number.isFinite(volume)) return;
    this.volume.set(Math.min(1, Math.max(0, volume)));
    if (volume > 0) this.muted.set(false);
    this.applyVolume();
  }

  setMuted(muted: boolean): void {
    this.muted.set(muted);
    if (!muted && this.volume() === 0) this.volume.set(0.5);
    this.applyVolume();
  }

  private seekTo(position: number): void {
    this.command({ type: 'seek', position: this.clamp(position) });
  }

  private command(command: Parameters<SyncService['send']>[0]): void {
    this.commandError.set('');
    void this.sync.send(command).then((result) => {
      if (!result.ok) this.commandError.set(result.message ?? this.t('player.commandRefused'));
    });
  }

  // --- Réglages locaux, propres à chaque participant ------------------------

  toggleMute(): void {
    this.muted.update((muted) => !muted);
    this.applyVolume();
  }

  /** Plein écran du cadre (vidéo + contrôles + discussion), pas de la vidéo seule. */
  fullscreen(): void {
    const target = this.stage()?.nativeElement ?? this.player()?.nativeElement;
    void target?.requestFullscreen?.().catch((error: unknown) => console.warn('[SyncPlayer] Plein écran refusé', error));
  }

  toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else this.fullscreen();
  }

  /** Mouvement de souris ou toucher : les contrôles réapparaissent, puis se cachent après 3 s en plein écran. */
  wake(): void {
    this.controlsIdle.set(false);
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.controlsIdle.set(this.fullscreenActive()), CONTROLS_IDLE_MS);
  }

  /**
   * Clic sur l'image : lecture ou pause pour tout le salon. Il attend 250 ms
   * pour qu'un double-clic (plein écran) ne lance pas aussi la lecture.
   */
  onVideoClick(event: MouseEvent): void {
    clearTimeout(this.clickTimer);
    if (event.detail > 1) return; // deuxième clic d'un double-clic
    this.clickTimer = setTimeout(() => this.togglePlay(), CLICK_DELAY_MS);
  }

  /**
   * Raccourcis clavier, partout sur la page du salon (aussi en plein écran) :
   * - espace ou K : lecture / pause pour tout le salon ;
   * - flèches gauche / droite : −5 / +5 s ; J / L : −10 / +10 s ;
   * - flèches haut / bas : volume (local, +/− 5 %) ; M : son coupé ; F : plein écran.
   * Ignorés pendant une saisie (discussion, titre, filtre, curseurs), avec
   * Ctrl / Cmd / Alt, et sans média chargé. Sur un bouton, l'espace le clique
   * déjà : seule cette touche y est laissée au bouton.
   */
  onKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || !this.media()) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    // Champs de saisie et curseurs (dont ceux de Media Chrome, qui gèrent déjà les flèches).
    if (
      target?.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"]), media-time-range, media-volume-range',
      )
    ) {
      return;
    }
    // Sur un bouton (le nôtre ou un de Media Chrome), espace et Entrée le cliquent déjà.
    const onButton = target?.closest('button, a, [role="button"]') || target?.tagName.startsWith('MEDIA-');
    if ((event.key === ' ' || event.key === 'Enter') && onButton) return;
    const actions: Record<string, () => void> = {
      ' ': () => this.togglePlay(),
      k: () => this.togglePlay(),
      ArrowLeft: () => this.skip(-ARROW_SKIP_SECONDS),
      ArrowRight: () => this.skip(ARROW_SKIP_SECONDS),
      j: () => this.skip(-SKIP_SECONDS),
      l: () => this.skip(SKIP_SECONDS),
      ArrowUp: () => this.changeVolume(VOLUME_STEP),
      ArrowDown: () => this.changeVolume(-VOLUME_STEP),
      m: () => this.toggleMute(),
      f: () => this.toggleFullscreen(),
    };
    const action = actions[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!action) return;
    event.preventDefault(); // pas de défilement de la page (espace, flèches)
    this.wake();
    action();
  }
  private readonly onDocumentKey = (event: KeyboardEvent) => this.onKey(event);

  /** Volume local (pas celui des autres), borné entre 0 et 1 ; monter le son le rétablit. */
  private changeVolume(delta: number): void {
    const volume = Math.round(Math.min(1, Math.max(0, this.volume() + delta)) * 100) / 100;
    this.volume.set(volume);
    if (delta > 0) this.muted.set(false);
    this.applyVolume();
  }

  /**
   * Double-clic sur la vidéo : plein écran du cadre (geste de l'utilisateur),
   * ou sortie. Écouté en phase de capture sur le document : il est arrêté
   * avant d'atteindre les contrôles natifs (Firefox mettrait sinon la vidéo
   * seule en plein écran, sans les messages).
   */
  private onDoubleClick(event: MouseEvent): void {
    const video = this.player()?.nativeElement;
    if (!video || !this.stage() || !event.composedPath().includes(video)) return;
    event.preventDefault();
    event.stopPropagation();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else this.fullscreen();
  }
  private readonly onDocumentDoubleClick = (event: MouseEvent) => this.onDoubleClick(event);

  /**
   * Vidéo seule en plein écran (bouton natif ou double-clic de Firefox) :
   * rien de la page ne s'affiche par-dessus, sauf les sous-titres. Le message
   * devient donc un sous-titre en haut à droite, retiré après 6 s.
   */
  private showAsCue(video: HTMLMediaElement, message: ChatMessage): void {
    if (typeof VTTCue === 'undefined' || typeof video.addTextTrack !== 'function') return;
    this.chatTrack ??= video.addTextTrack('captions', 'Discussion');
    this.chatTrack.mode = 'showing';
    const start = video.currentTime;
    const text = message.image ? `🖼 ${message.text || this.t('chat.imageToast')}` : message.text;
    const cue = new VTTCue(start, start + 3600, `${message.from.name} : ${text}`);
    cue.line = 0; // en haut
    cue.position = 98; // à droite
    cue.align = 'end';
    this.chatTrack.addCue(cue);
    const track = this.chatTrack;
    const timer = setTimeout(() => {
      this.toastTimers.delete(timer);
      track.removeCue(cue);
    }, CHAT_TOAST_MS);
    this.toastTimers.add(timer);
  }
  /** Piste de sous-titres de la discussion (vidéo seule en plein écran). */
  private chatTrack?: TextTrack;

  /**
   * Le bouton plein écran natif de Firefox met la vidéo seule en plein
   * écran. On tente de passer au cadre (pour voir les messages) sans quitter
   * le plein écran : si le navigateur refuse (il exige un geste direct de
   * l'utilisateur), la vidéo reste en plein écran, sans les messages.
   */
  private fullscreenChanged(): void {
    const current = document.fullscreenElement;
    const stage = this.stage()?.nativeElement;
    if (stage && current && current === this.player()?.nativeElement) {
      void stage
        .requestFullscreen()
        .catch((error: unknown) => console.warn('[SyncPlayer] Plein écran de la vidéo seule : sans les messages', error));
    }
    this.fullscreenActive.set(!!stage && current === stage);
    if (this.fullscreenActive()) {
      this.wake();
    } else {
      clearTimeout(this.idleTimer);
      this.controlsIdle.set(false);
      this.chatToasts.set([]);
    }
  }

  /** Message d'un autre pendant le plein écran : une bulle de 6 s, 3 au plus à la fois. */
  private showMessage(message: ChatMessage): void {
    if (message.from.id === this.session()?.participant.id) return;
    const video = this.player()?.nativeElement;
    if (video && document.fullscreenElement === video) {
      this.showAsCue(video, message);
      return;
    }
    // La discussion est affichée à côté : pas besoin de bulle par-dessus la vidéo.
    if (!this.fullscreenActive() || this.chatOpen()) return;
    this.chatToasts.update((toasts) => [...toasts, message].slice(-CHAT_TOASTS));
    const timer = setTimeout(() => {
      this.toastTimers.delete(timer);
      this.chatToasts.update((toasts) => toasts.filter((toast) => toast.id !== message.id));
    }, CHAT_TOAST_MS);
    this.toastTimers.add(timer);
  }

  /** Clic demandé par la règle d'autoplay : la lecture peut alors démarrer. */
  enableSound(): void {
    this.needsGesture.set(false);
    this.apply();
  }

  retry(): void {
    const mediaId = this.requestedId;
    this.requestedId = null;
    this.loadMedia(mediaId);
  }

  // --- Actions venues d'ailleurs que nos contrôles ----------------------------------
  //
  // Le lecteur n'affiche pas les contrôles du navigateur, mais l'élément peut
  // encore changer sans passer par nos boutons : touche multimédia, casque,
  // menu contextuel du navigateur. On ne voit alors que les événements play,
  // pause et seeked. Règle :
  // - le lecteur marque chaque play(), pause() ou saut qu'il fait lui-même
  //   (appliquer l'état du salon, corriger la dérive) ; leurs événements sont
  //   ignorés, ce qui empêche toute boucle d'écho ;
  // - tout autre play, pause ou saut vient de l'utilisateur (touche
  //   multimédia, casque, menu du navigateur) : à la fin du geste, on
  //   envoie au salon l'état auquel il a mené le lecteur.

  onNativePlay(): void {
    if (this.selfPlay) {
      this.selfPlay = false;
      return;
    }
    // Lancer la lecture soi-même vaut le clic demandé par la règle d'autoplay.
    if (this.needsGesture()) {
      this.needsGesture.set(false);
      if (this.state() && !this.state()!.paused) this.apply();
    }
    this.userChangedPlayer();
  }

  onNativePause(): void {
    if (this.selfPause) {
      this.selfPause = false;
      return;
    }
    this.userChangedPlayer();
  }

  onNativeSeeked(): void {
    if (this.liveStream()) return; // une diffusion ne se déplace pas : le salon s'en charge
    const element = this.player()?.nativeElement;
    const self = this.selfSeek;
    if (element && self && Date.now() - self.at < SELF_SEEK_MEMORY_MS && Math.abs(element.currentTime - self.target) < 0.25) {
      this.selfSeek = null;
      return;
    }
    this.userChangedPlayer();
  }

  /**
   * L'utilisateur vient de changer le lecteur. La surveillance le laisse tel
   * quel le temps du geste, puis on envoie au salon ce qui diffère de son état.
   */
  private userChangedPlayer(): void {
    if (!this.ready()) return;
    this.nativeCommandUntil = Date.now() + NATIVE_SETTLE_MS + CORRECTION_INTERVAL_MS;
    clearTimeout(this.nativeTimer);
    this.nativeTimer = setTimeout(() => this.sendUserChange(), NATIVE_SETTLE_MS);
  }

  private sendUserChange(): void {
    const current = this.ready();
    if (!current) return;
    const { element, state } = current;
    this.nativeCommandUntil = Date.now() + CORRECTION_INTERVAL_MS;

    const expected = this.clamp(expectedPosition(state, this.sync.serverNow()));
    const live = this.liveStream() !== null; // diffusion : pas de position propre
    if (!live && Math.abs(element.currentTime - expected) > NATIVE_SEEK_THRESHOLD && !this.atEnd(element)) {
      console.debug('[SyncPlayer] Saut depuis les contrôles natifs', element.currentTime);
      this.command({ type: 'seek', position: this.clamp(element.currentTime) });
    }
    // La pause automatique en fin de média est traitée par onEnded.
    if (element.paused && !state.paused && !this.atEnd(element)) {
      console.debug('[SyncPlayer] Pause depuis les contrôles natifs');
      this.command({ type: 'pause' });
    } else if (!element.paused && state.paused) {
      console.debug('[SyncPlayer] Lecture depuis les contrôles natifs');
      this.command({ type: 'play' });
    }
  }

  /** Les actions du lecteur lui-même sur l'élément passent par ces trois fonctions. */
  private selfPlayElement(element: HTMLMediaElement): Promise<void> | undefined {
    this.selfPlay = true;
    const result = element.play();
    return result?.catch((error: unknown) => {
      this.selfPlay = false; // refusé : aucun événement play ne viendra
      throw error;
    });
  }

  private selfPauseElement(element: HTMLMediaElement): void {
    if (element.paused) return;
    this.selfPause = true;
    element.pause();
  }

  private selfSeekElement(element: HTMLMediaElement, position: number): void {
    this.selfSeek = { target: position, at: Date.now() };
    element.currentTime = position;
  }

  /** Volume ou sourdine changés avec les contrôles natifs : réglage local, reflété dans nos curseurs. */
  onVolumeChange(): void {
    const element = this.player()?.nativeElement;
    if (!element) return;
    this.volume.set(element.volume);
    this.muted.set(element.muted);
  }

  // --- Événements du lecteur ------------------------------------------------------

  onLoadedMetadata(): void {
    const element = this.player()?.nativeElement;
    if (!element) return;
    // Une diffusion n'a pas de durée (direct) : on garde celle du média.
    if (!this.liveStream()) this.duration.set(Number.isFinite(element.duration) ? element.duration : 0);
    this.applyVolume();
    this.apply();
  }

  onTimeUpdate(): void {
    const element = this.player()?.nativeElement;
    if (element && !this.liveStream()) this.position.set(element.currentTime);
  }

  /** Fin du média : le salon passe en pause (le serveur ignore les doublons). */
  onEnded(): void {
    const state = this.state();
    const element = this.player()?.nativeElement;
    // Diffusion : c'est le lecteur de celui qui partage qui signale la fin.
    if (!state || state.paused || !element || this.liveStream()) return;
    this.command({ type: 'ended', version: state.version, position: element.duration });
  }

  onMediaError(): void {
    // L'élément ne donne qu'une erreur générique. Pour expliquer la cause
    // (quota gratuit du jour atteint, lien expiré, média supprimé), on relit
    // le code HTTP de l'URL en ne demandant qu'un octet.
    console.error('[SyncPlayer] Le lecteur a signalé une erreur');
    const media = this.media();
    if (media?.source === 'local') {
      // Fichier de l'appareil : pas de serveur à interroger. On oublie cette
      // copie pour que « Réessayer » en fasse choisir une autre.
      this.localFiles.forget(media.id);
      this.error.set(this.t('player.localBroken'));
      return;
    }
    if (media?.source === 'p2p' && media.owner?.id !== this.session()?.participant.id) {
      // Flux interrompu (pair parti, connexion coupée) : « Réessayer » se reconnecte.
      if (media.owner) this.p2p.forget(media.owner.id);
      this.error.set(this.t('player.p2pInterrupted', { name: media.owner?.name ?? '' }));
      return;
    }
    this.error.set(this.t('player.errorDefault'));
    const url = this.url();
    if (!url) return;
    void fetch(url, { headers: { Range: 'bytes=0-0' } })
      .then((response) => {
        if (this.url() !== url) return; // le salon a changé de média entre-temps
        console.warn('[SyncPlayer] Cause de l’erreur de lecture : HTTP', response.status);
        this.error.set(this.t(mediaErrorMessage(response.status)));
      })
      .catch(() => undefined); // réseau coupé : le message générique reste
  }

  formatTime = formatTime;

  // --- Chargement du média ---------------------------------------------------

  /**
   * Flux : état du salon -> MediaService.streamUrl -> GET /api/media/:id/url
   * (jeton de salon) -> URL signée temporaire -> src du lecteur. Le navigateur
   * charge ensuite le fichier par requêtes Range (206 Partial Content).
   */
  private loadMedia(mediaId: string | null): void {
    if (mediaId === this.requestedId) return;
    this.requestedId = mediaId;
    this.resetPlayer();
    if (!mediaId) return;

    this.mediaService.streamUrl(mediaId).subscribe({
      next: ({ url, media }) => {
        if (this.requestedId !== mediaId) return; // le salon a déjà changé de média
        this.media.set(media);
        this.mediaChange.emit(media);
        if (media.source === 'local') {
          // Pas d'URL : chacun lit sa copie (fichier ou dossier déjà choisi pendant la session ?).
          this.duration.set(media.duration ?? 0);
          this.findLocalCopy(media);
          return;
        }
        if (media.source === 'p2p') {
          this.duration.set(media.duration ?? 0);
          this.startP2p(media);
          return;
        }
        console.debug('[SyncPlayer] URL de lecture reçue', mediaId);
        this.url.set(url ?? '');
      },
      error: (error: HttpErrorResponse) => {
        if (this.requestedId !== mediaId) return;
        console.error('[SyncPlayer] Média impossible à charger', error.status);
        const serverMessage: unknown = error.error?.message;
        this.error.set(typeof serverMessage === 'string' ? serverMessage : this.t('player.loadFailed'));
      },
    });
  }

  private resetPlayer(): void {
    if (this.media()) this.mediaChange.emit(null);
    this.media.set(null);
    this.url.set('');
    this.releaseLocalFile();
    this.p2p.stopLive();
    this.p2p.setLiveSource(null);
    this.liveStream.set(null);
    clearTimeout(this.nativeTimer);
    this.chatTrack = undefined; // nouvel élément vidéo : nouvelle piste
    this.selfPlay = false;
    this.selfPause = false;
    this.selfSeek = null;
    this.nativeCommandUntil = 0;
    this.localKind.set(null);
    this.p2pStatus.set('idle');
    this.localError.set('');
    this.checkingLocal.set(false);
    this.error.set('');
    this.commandError.set('');
    this.position.set(0);
    this.duration.set(0);
    this.drift.set(null);
    this.needsGesture.set(false);
    this.correcting = false;
    this.resetBuffering();
  }

  // --- Application de l'état partagé ------------------------------------------

  /** Lecteur et état, seulement quand le lecteur a chargé le média du salon. */
  private ready(): { element: HTMLMediaElement; state: PlaybackState } | null {
    const element = this.player()?.nativeElement;
    const state = this.state();
    if (!element || !state || this.media()?.id !== state.mediaId) return null;
    // Avant les métadonnées, on ne peut pas se déplacer : onLoadedMetadata rappellera apply().
    // Une diffusion n'a rien à charger d'avance (et pas d'image tant que la source
    // est en pause) : elle est prête dès que la connexion est établie.
    return element.readyState >= HAVE_METADATA || this.liveStream() ? { element, state } : null;
  }

  /** Aligne le lecteur sur l'état partagé (appelé à chaque nouvel état). */
  private apply(): void {
    const current = this.ready();
    if (!current) return;
    const { element, state } = current;

    if (this.liveStream()) return this.applyLive(element, state);
    if (state.paused) {
      this.selfPauseElement(element);
      element.playbackRate = state.rate;
      this.correcting = false;
      this.drift.set(null);
      const expected = this.clamp(expectedPosition(state, this.sync.serverNow()));
      if (Math.abs(element.currentTime - expected) > PAUSED_TOLERANCE) this.selfSeekElement(element, expected);
    } else {
      this.correct(element, state);
      this.resume(element);
    }
    this.position.set(element.currentTime);
  }

  /**
   * Diffusion (qualité adaptée) : l'image vient du lecteur de celui qui
   * partage, déjà synchronisé. On ne fait que lire ou mettre en pause ; la
   * position affichée est celle du salon.
   */
  private applyLive(element: HTMLMediaElement, state: PlaybackState): void {
    this.drift.set(null);
    if (this.scrubPosition() === null) this.position.set(this.clamp(expectedPosition(state, this.sync.serverNow())));
    if (Date.now() < this.nativeCommandUntil) return;
    if (state.paused) this.selfPauseElement(element);
    else this.resume(element);
  }

  /** Corrige la dérive : rien, léger changement de vitesse, ou saut. */
  private correct(element: HTMLMediaElement, state: PlaybackState): void {
    this.lastCorrectionAt = Date.now();
    // Le salon a dépassé la fin du média et le lecteur y est déjà : rien à rattraper.
    const duration = this.duration();
    if (duration > 0 && this.atEnd(element) && expectedPosition(state, this.sync.serverNow()) >= duration) {
      this.drift.set(null);
      return;
    }

    const correction = driftCorrection(state, element.currentTime, this.sync.serverNow(), this.correcting);
    this.drift.set(correction.drift);

    if (correction.type === 'seek') {
      this.selfSeekElement(element, this.clamp(correction.position));
      element.playbackRate = state.rate;
      this.correcting = false;
    } else if (correction.type === 'rate') {
      element.playbackRate = correction.rate;
      this.correcting = true;
    } else {
      element.playbackRate = state.rate;
      this.correcting = false;
    }
  }

  /** Lance la lecture locale si le salon lit et que le lecteur est arrêté. */
  private resume(element: HTMLMediaElement): void {
    if (!element.paused || this.atEnd(element) || this.needsGesture()) return;
    // play() est refusé tant que l'utilisateur n'a pas interagi avec la page.
    this.selfPlayElement(element)?.catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        console.warn('[SyncPlayer] Lecture automatique bloquée par le navigateur');
        this.needsGesture.set(true);
      } else if (!(error instanceof DOMException && error.name === 'AbortError')) {
        console.error('[SyncPlayer] Lecture impossible', error);
      }
    });
  }

  /** Boucle de surveillance : position affichée, buffering, dérive. */
  private tick(): void {
    if (this.error()) return this.releaseRoom();
    const current = this.ready();
    if (!current) return;
    const { element, state } = current;

    if (this.liveStream()) {
      // Diffusion affichée : prêt pour le lancement automatique (pas de mise en mémoire tampon ici).
      this.reportReady(false);
      return this.applyLive(element, state);
    }
    if (this.scrubPosition() === null) this.position.set(element.currentTime);
    const stalled = this.watchBuffering(element, state);
    this.reportReady(stalled);

    // Commande native en route : on laisse le lecteur tel que l'utilisateur l'a mis.
    if (Date.now() < this.nativeCommandUntil) return;

    if (state.paused) {
      this.selfPauseElement(element);
      return;
    }
    if (this.needsGesture() || Date.now() - this.lastCorrectionAt < CORRECTION_INTERVAL_MS) return;

    // Le salon lit : on suit, même si le lecteur s'est arrêté sans événement
    // de pause (blocage du navigateur, par exemple).
    this.resume(element);
    // Pendant un blocage, un saut ne ferait que relancer le chargement.
    if (stalled) this.lastCorrectionAt = Date.now();
    else this.correct(element, state);
  }

  /**
   * Signale au salon un blocage de plus de 0,5 s, puis la fin du blocage. Les
   * blocages plus courts (après chaque lecture ou saut) sont ignorés, sinon le
   * salon se mettrait sans cesse en pause.
   */
  private watchBuffering(element: HTMLMediaElement, state: PlaybackState): boolean {
    const stalled = element.readyState < HAVE_FUTURE_DATA && !this.atEnd(element);
    // Le salon veut lire : soit il lit, soit il est en pause pour attendre quelqu'un.
    const roomWantsPlayback = !state.paused || this.waitingFor().length > 0;

    if (this.bufferingReported) {
      // On ne repart qu'avec assez d'avance : le blocage reste affiché d'ici là.
      this.buffering.set(roomWantsPlayback);
      this.updateP2pSpeed();
      if (stalled) return true;
      if (this.enoughBuffered(element)) {
        this.sync.bufferEnd();
        this.lastBufferEndAt = Date.now();
        this.resetBuffering();
        return false;
      }
      return true;
    }
    this.buffering.set(stalled && roomWantsPlayback);
    if (!stalled || !roomWantsPlayback || this.needsGesture()) {
      this.stalledSince = null;
      return stalled;
    }

    this.stalledSince ??= Date.now();
    if (Date.now() - this.stalledSince > BUFFERING_REPORT_DELAY_MS) {
      // Blocages rapprochés : la connexion suit à peine, on demande plus d'avance.
      this.rebufferAhead =
        Date.now() - this.lastBufferEndAt < REBUFFER_STREAK_MS
          ? Math.min(this.rebufferAhead * 2, REBUFFER_AHEAD_MAX_SECONDS)
          : REBUFFER_AHEAD_SECONDS;
      console.debug('[SyncPlayer] Blocage signalé au salon ; reprise avec', this.rebufferAhead, 's d’avance');
      this.sync.bufferStart();
      this.bufferingReported = true;
      this.reportedAt = Date.now();
    }
    return stalled;
  }

  /**
   * Assez d'avance pour repartir : `rebufferAhead` secondes en mémoire, ou la
   * fin du média, ou le navigateur ne télécharge plus (il n'en prendra pas
   * davantage), ou l'attente approche de la limite du serveur.
   */
  private enoughBuffered(element: HTMLMediaElement): boolean {
    const ranges = element.buffered;
    if (!ranges) return true;
    const now = element.currentTime;
    let ahead = 0;
    for (let i = 0; i < ranges.length; i += 1) {
      if (ranges.start(i) <= now + 0.1 && ranges.end(i) > now) ahead = Math.max(ahead, ranges.end(i) - now);
    }
    const duration = element.duration;
    return (
      ahead >= this.rebufferAhead ||
      (Number.isFinite(duration) && now + ahead >= duration - 0.5) ||
      element.networkState === NETWORK_IDLE ||
      Date.now() - this.reportedAt >= REBUFFER_MAX_WAIT_MS
    );
  }

  /** Partage direct, côté spectateur : débit reçu et débit de la vidéo, pour expliquer l'attente. */
  private updateP2pSpeed(): void {
    const media = this.media();
    if (media?.source !== 'p2p' || media.owner?.id === this.session()?.participant.id) {
      this.p2pSpeed.set(null);
      return;
    }
    this.p2pSpeed.set(this.p2p.speed(media.id, media.duration ?? 0));
  }

  /**
   * Lancement automatique d'un média : le salon attend que chacun l'ait
   * chargé (il nous compte dans `waitingFor`). Dès que notre lecteur peut lire
   * sans s'être bloqué, on le dit au salon (`buffer:end`), en le répétant chaque seconde au cas où
   * le message se perdrait pendant une reconnexion.
   */
  private reportReady(stalled: boolean): void {
    const me = this.session()?.participant.id;
    // Blocage déjà signalé : watchBuffering ne dira « prêt » qu'avec assez d'avance.
    if (stalled || this.bufferingReported) return;
    if (!me || !this.waitingFor().some((participant) => participant.id === me)) return;
    if (Date.now() - this.readySentAt < READY_RESEND_MS) return;
    this.readySentAt = Date.now();
    console.debug('[SyncPlayer] Média chargé : prêt pour le salon');
    this.sync.bufferEnd();
  }

  /**
   * Notre lecteur est en erreur (fichier illisible, lien expiré…) : il ne chargera
   * jamais, alors on ne fait pas attendre le salon (jusqu'à 45 s) ni rester en pause
   * à cause de nous. Les autres continuent ; le message d'erreur reste affiché ici.
   */
  private releaseRoom(): void {
    const me = this.session()?.participant.id;
    const holdingRoom = this.bufferingReported || (!!me && this.waitingFor().some((participant) => participant.id === me));
    if (holdingRoom && Date.now() - this.readySentAt >= READY_RESEND_MS) {
      this.readySentAt = Date.now();
      console.debug('[SyncPlayer] Lecteur en erreur : le salon n’attend plus ce participant');
      this.sync.bufferEnd();
    }
    if (this.bufferingReported) this.resetBuffering();
    this.buffering.set(false);
  }

  private resetBuffering(): void {
    this.stalledSince = null;
    this.bufferingReported = false;
    this.buffering.set(false);
    this.p2pSpeed.set(null);
  }

  private applyVolume(): void {
    const element = this.player()?.nativeElement;
    if (!element) return;
    element.volume = this.volume();
    element.muted = this.muted();
  }

  private atEnd(element: HTMLMediaElement): boolean {
    return element.ended || (Number.isFinite(element.duration) && element.currentTime >= element.duration - 0.05);
  }

  /** Garde une position entre 0 et la durée du média. */
  private clamp(position: number): number {
    const duration = this.duration();
    return Math.max(0, duration > 0 ? Math.min(position, duration) : position);
  }
}
