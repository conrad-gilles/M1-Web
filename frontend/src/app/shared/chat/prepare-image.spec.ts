import { ImageError, ImageTools, MAX_IMAGE_BYTES, fitWithin, prepareChatImage } from './prepare-image';

/** Faux outils du navigateur : image décodée de la taille voulue, encodage de la taille demandée. */
function tools(width: number, height: number, encodedSizes: number[]) {
  const calls: { width: number; height: number; type: string; quality: number }[] = [];
  const close = vi.fn();
  const fake: ImageTools = {
    decode: async () => ({ width, height, source: {} as CanvasImageSource, close }),
    encode: async (_source, w, h, type, quality) => {
      calls.push({ width: w, height: h, type, quality });
      const size = encodedSizes[calls.length - 1];
      return size === undefined ? null : new Blob([new Uint8Array(size)], { type });
    },
  };
  return { fake, calls, close };
}

describe('préparation d’une image pour la discussion', () => {
  it('réduit en gardant les proportions, jamais d’agrandissement', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1280, height: 960 });
    expect(fitWithin(1080, 1920)).toEqual({ width: 720, height: 1280 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it('GIF : envoyé tel quel (animation gardée), refusé au-delà de 2 Mo', async () => {
    const gif = new File([new Uint8Array(100)], 'a.gif', { type: 'image/gif' });
    expect(await prepareChatImage(gif)).toBe(gif);

    const big = new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], 'b.gif', { type: 'image/gif' });
    await expect(prepareChatImage(big)).rejects.toEqual(new ImageError('too-big'));
  });

  it('photo : réduite à 1280 px et recompressée en WebP', async () => {
    const { fake, calls, close } = tools(4000, 3000, [300_000]);

    const blob = await prepareChatImage(new File(['x'], 'photo.jpg', { type: 'image/jpeg' }), fake);

    expect(blob.size).toBe(300_000);
    expect(calls).toEqual([{ width: 1280, height: 960, type: 'image/webp', quality: 0.85 }]);
    expect(close).toHaveBeenCalled();
  });

  it('encore trop lourde : un second essai plus petit ; sinon, refusée', async () => {
    const second = tools(4000, 3000, [MAX_IMAGE_BYTES + 1, 500_000]);
    expect((await prepareChatImage(new File(['x'], 'p.png', { type: 'image/png' }), second.fake)).size).toBe(500_000);
    expect(second.calls.map((call) => call.width)).toEqual([1280, 960]);

    const never = tools(4000, 3000, [MAX_IMAGE_BYTES + 1, MAX_IMAGE_BYTES + 1]);
    await expect(prepareChatImage(new File(['x'], 'p.png', { type: 'image/png' }), never.fake)).rejects.toEqual(
      new ImageError('too-big'),
    );
  });

  it('image illisible par le navigateur (HEIC, fichier abîmé) : refusée', async () => {
    const broken: ImageTools = {
      decode: () => Promise.reject(new Error('illisible')),
      encode: () => Promise.resolve(null),
    };

    await expect(prepareChatImage(new File(['x'], 'p.heic', { type: 'image/heic' }), broken)).rejects.toEqual(
      new ImageError('unsupported'),
    );
  });
});
