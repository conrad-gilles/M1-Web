import { Component, ElementRef, OnDestroy, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { ImageError, prepareChatImage } from '../../shared/chat/prepare-image';
import { I18nService } from '../../shared/i18n/i18n.service';
import { IconComponent } from '../../shared/icons/icon';
import { ChatMessage } from '../../shared/models/chat-message.model';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { SyncService } from '../../shared/services/sync.service';

/** Identique au backend (backend/src/sync/chat.js). */
export const MAX_CHAT_LENGTH = 500;

/**
 * Discussion du salon, en temps réel par le WebSocket du salon. Le serveur
 * vérifie et horodate chaque message, et donne l'auteur d'après le jeton.
 * Les messages sont affichés comme du texte (interpolation Angular), jamais
 * comme du HTML.
 */
@Component({
  selector: 'app-chat',
  imports: [ReactiveFormsModule, IconComponent],
  templateUrl: './chat.html',
  styleUrl: './chat.css',
})
export class ChatComponent implements OnDestroy {
  private readonly sync = inject(SyncService);
  private readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly server = this.i18n.server;
  private readonly session = inject(RoomSessionService).session;

  readonly messages = this.sync.chatMessages;
  readonly online = this.sync.online;
  readonly sending = signal(false);
  readonly error = signal('');
  readonly maxLength = MAX_CHAT_LENGTH;
  readonly text = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.maxLength(MAX_CHAT_LENGTH), Validators.pattern(/\S/)],
  });
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private readonly imageInput = viewChild<ElementRef<HTMLInputElement>>('imageInput');
  /** Adresse locale (blob:) de chaque image affichée, créée une fois par message. */
  private readonly imageUrls = new Map<string, string>();

  constructor() {
    // Nouveau message : la liste défile jusqu'au plus récent.
    effect(() => {
      this.messages();
      const list = this.list()?.nativeElement;
      untracked(() => queueMicrotask(() => list && (list.scrollTop = list.scrollHeight)));
    });
  }

  isMine(authorId: string): boolean {
    return authorId === this.session()?.participant.id;
  }

  /** Heure du message (heure du serveur), selon la langue choisie. */
  time(at: number): string {
    return new Date(at).toLocaleTimeString(this.i18n.locale(), { hour: '2-digit', minute: '2-digit' });
  }

  ngOnDestroy(): void {
    for (const url of this.imageUrls.values()) URL.revokeObjectURL(url);
  }

  /** Adresse de l'image d'un message (null si elle a quitté l'historique du salon). */
  imageUrl(message: ChatMessage): string | null {
    if (!message.image?.data) return null;
    let url = this.imageUrls.get(message.id);
    if (!url) {
      url = URL.createObjectURL(new Blob([message.image.data], { type: message.image.type }));
      this.imageUrls.set(message.id, url);
    }
    return url;
  }

  pickImage(): void {
    this.imageInput()?.nativeElement.click();
  }

  onImageChosen(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void this.sendImage(file);
  }

  /** Image collée dans le champ du message (capture d'écran, image copiée). */
  onPaste(event: ClipboardEvent): void {
    const file = Array.from(event.clipboardData?.files ?? []).find((item) => item.type.startsWith('image/'));
    if (!file) return;
    event.preventDefault();
    void this.sendImage(file);
  }

  /** Prépare l'image (photo réduite, GIF tel quel) et l'envoie, avec le texte saisi comme légende. */
  async sendImage(file: File): Promise<void> {
    if (this.sending() || !this.online()) return;
    this.sending.set(true);
    this.error.set('');
    try {
      const image = await prepareChatImage(file);
      const caption = this.text.value.trim();
      const result = await this.sync.sendChatImage(image, caption);
      if (result.ok) this.text.setValue('');
      else this.error.set(result.message ?? this.t('chat.failed'));
    } catch (error) {
      console.warn('[Chat] Image non envoyée', error);
      this.error.set(
        error instanceof ImageError && error.problem === 'too-big' ? this.t('chat.imageTooBig') : this.t('chat.imageUnsupported'),
      );
    } finally {
      this.sending.set(false);
    }
  }

  send(): void {
    if (this.text.invalid || this.sending()) return;
    this.sending.set(true);
    this.error.set('');
    void this.sync.sendChat(this.text.value).then((result) => {
      this.sending.set(false);
      if (result.ok) this.text.setValue('');
      else this.error.set(result.message ?? this.t('chat.failed'));
    });
  }
}
