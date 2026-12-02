/**
 * Identifiant aléatoire au format UUID v4.
 *
 * `crypto.randomUUID()` n'existe que sur les origines sécurisées (HTTPS ou
 * localhost) : appelée sur `http://192.168.x.x:3000` (essai depuis un
 * téléphone, réseau local), elle lève « randomUUID is not a function » et la
 * page du salon reste blanche. `crypto.getRandomValues()` fonctionne partout.
 */
export function randomId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variante RFC 4122
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
