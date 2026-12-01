/*
 * Image pour la discussion, préparée dans le navigateur avant l'envoi :
 * - un GIF part tel quel (le réduire perdrait l'animation) ;
 * - une photo (PNG, JPEG, WebP…) est réduite à MAX_SIDE pixels de côté et
 *   recompressée, ce qui la ramène à quelques centaines de Ko.
 * Le serveur n'accepte que PNG, JPEG, WebP et GIF de 2 Mo au plus.
 */

/** Identique au backend (backend/src/sync/chat.js). */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
/** Plus grand côté d'une photo après réduction. */
export const MAX_SIDE = 1280;

export type ImageProblem = 'too-big' | 'unsupported';

export class ImageError extends Error {
  constructor(readonly problem: ImageProblem) {
    super(`Image : ${problem}`);
  }
}

/** Ce dont la préparation a besoin du navigateur (remplacé dans les tests). */
export interface ImageTools {
  decode(file: Blob): Promise<{ width: number; height: number; source: CanvasImageSource; close?: () => void }>;
  encode(source: CanvasImageSource, width: number, height: number, type: string, quality: number): Promise<Blob | null>;
}

export const browserImageTools: ImageTools = {
  async decode(file) {
    const bitmap = await createImageBitmap(file);
    return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
  },
  encode(source, width, height, type, quality) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')?.drawImage(source, 0, 0, width, height);
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  },
};

/** Taille réduite qui garde les proportions, MAX_SIDE au plus de chaque côté. */
export function fitWithin(width: number, height: number, max = MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Prépare l'image à envoyer, ou échoue avec une ImageError (trop lourde, illisible). */
export async function prepareChatImage(file: File, tools: ImageTools = browserImageTools): Promise<Blob> {
  if (file.type === 'image/gif') {
    if (file.size > MAX_IMAGE_BYTES) throw new ImageError('too-big');
    return file;
  }
  let decoded: Awaited<ReturnType<ImageTools['decode']>>;
  try {
    decoded = await tools.decode(file);
  } catch {
    throw new ImageError('unsupported'); // HEIC, SVG, fichier abîmé…
  }
  try {
    // Deux essais : taille normale, puis plus petite et plus compressée.
    for (const [side, quality] of [
      [MAX_SIDE, 0.85],
      [960, 0.7],
    ] as const) {
      const { width, height } = fitWithin(decoded.width, decoded.height, side);
      const blob = await tools.encode(decoded.source, width, height, 'image/webp', quality);
      // Navigateur qui ne sait pas écrire de WebP : il renvoie un PNG, accepté aussi.
      if (blob && blob.size <= MAX_IMAGE_BYTES) return blob;
    }
  } finally {
    decoded.close?.();
  }
  throw new ImageError('too-big');
}
