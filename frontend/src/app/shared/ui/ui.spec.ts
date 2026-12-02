import { translate } from '../i18n/i18n.service';
import { TranslationKey } from '../i18n/translations';
import { avatarClass, initialOf } from './avatar';
import { formatDate, formatMimeType, formatSize } from './format';

const fr = (key: TranslationKey, params?: Record<string, string | number>) => translate('fr', key, params);

describe('formatage pour l’affichage', () => {
  it('tailles, dates et types', () => {
    expect(formatSize(512, fr)).toBe('512 o');
    expect(formatSize(2048, fr)).toBe('2.0 Ko');
    expect(formatSize(3 * 1024 * 1024, fr)).toBe('3.0 Mo');
    expect(formatSize(5 * 1024 ** 4, fr)).toBe('5120.0 Go');
    expect(formatMimeType('audio/mpeg')).toBe('MPEG');
    expect(formatMimeType('video/mp4')).toBe('MP4');
    expect(formatDate('2026-11-15T10:00:00.000Z', 'fr-FR')).toBe('15 nov. 2026');
  });
});

describe('pastille d’un participant', () => {
  it('même identifiant, même couleur (c1 à c6) ; initiale en majuscule', () => {
    expect(avatarClass('p1')).toBe(avatarClass('p1'));
    expect(avatarClass('p1')).toMatch(/^avatar c[1-6]$/);
    const colours = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(avatarClass));
    expect(colours.size).toBeGreaterThan(1);
    expect(initialOf(' alex')).toBe('A');
    expect(initialOf('   ')).toBe('?');
  });
});
