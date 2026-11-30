/*
 * Commandes du lecteur : composants Media Chrome (https://github.com/muxinc/media-chrome,
 * MIT), utilisés « contrôlés » : sans <media-controller>, ils ne touchent jamais
 * au <video>. Le lecteur leur donne l'état à afficher (attributs media*) et
 * reçoit leurs demandes (événements media*request), qu'il change en commandes
 * pour tout le salon. Enregistrés une seule fois, au démarrage (main.ts).
 */
import 'media-chrome/media-play-button';
import 'media-chrome/media-seek-backward-button';
import 'media-chrome/media-seek-forward-button';
import 'media-chrome/media-time-range';
import 'media-chrome/media-time-display';
import 'media-chrome/media-mute-button';
import 'media-chrome/media-volume-range';
import 'media-chrome/media-fullscreen-button';
import 'media-chrome/lang/fr';
import { setLanguage } from 'media-chrome/utils/i18n';

/** Les infobulles et libellés d'accessibilité des commandes suivent la langue de l'interface. */
export function useMediaChromeLanguage(language: 'fr' | 'en'): void {
  setLanguage(language);
}
