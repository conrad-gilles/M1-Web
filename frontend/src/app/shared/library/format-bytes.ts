import { TranslationKey } from '../i18n/translations';

type Translate = (key: TranslationKey, values?: Record<string, string | number>) => string;

/** Taille lisible (« 1,5 Go »), avec les unités de la langue choisie. */
export function formatBytes(bytes: number, t: Translate): string {
  if (bytes < 1024) return t('size.bytes', { n: bytes });
  const units = t('size.units').split(',');
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}
