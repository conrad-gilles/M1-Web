import { randomId } from './random-id';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('randomId', () => {
  it('donne un UUID v4', () => {
    expect(randomId()).toMatch(UUID_V4);
  });

  it('sur une origine non sécurisée (pas de crypto.randomUUID) : un UUID v4 valide, et différent à chaque appel', () => {
    const original = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(crypto), 'randomUUID');
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      const ids = Array.from({ length: 200 }, () => randomId());
      expect(ids.every((id) => UUID_V4.test(id))).toBe(true);
      expect(new Set(ids).size).toBe(200);
    } finally {
      delete (crypto as { randomUUID?: unknown }).randomUUID;
      if (original) Object.defineProperty(Object.getPrototypeOf(crypto), 'randomUUID', original);
    }
  });
});
