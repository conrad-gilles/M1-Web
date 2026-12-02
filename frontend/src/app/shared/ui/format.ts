import { Translate } from '../i18n/i18n.service';

/** Taille lisible (« 3.4 Mo » / « 3.4 MB »), dans la langue de l'interface. */
export function formatSize(bytes: number, t: Translate): string {
  if (bytes < 1024) return t('size.bytes', { n: bytes });
  const units = t('size.units').split(',');
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`;
}

/** Date courte (« 24 nov. 2026 » / « 24 Nov 2026 »). */
export function formatDate(iso: string, locale: string): string {
  return new Date(iso).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** « audio/mpeg » → « MPEG », « video/mp4 » → « MP4 ». */
export function formatMimeType(mimeType: string): string {
  return mimeType.replace(/^(audio|video)\//, '').toUpperCase();
}
