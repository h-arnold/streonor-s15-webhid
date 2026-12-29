import { S15Error } from './errors.js';
import { validateJpeg } from './protocol.js';

export type S15ImageSource = CanvasImageSource | Blob;

export interface S15ImageOptions {
  /**
  Canvas JPEG quality from 0 to 1. Defaults to 0.92.
  */
  readonly quality?: number;
}

interface CanvasTarget {
  readonly context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  readonly encode: () => Promise<Blob>;
}

function validateQuality(quality: number): void {
  if (!Number.isFinite(quality) || quality < 0 || quality > 1) {
    throw new RangeError(`JPEG quality must be from 0 to 1; received ${String(quality)}.`);
  }
}

function canvasTarget(size: number, quality: number): CanvasTarget {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(size, size);
    const context = canvas.getContext('2d');
    if (context === null) {
      throw new S15Error('IMAGE_ENCODE_FAILED', 'Could not acquire a 2D OffscreenCanvas context.');
    }
    return {
      context,
      encode: () => canvas.convertToBlob({ type: 'image/jpeg', quality }),
    };
  }

  if (typeof document === 'undefined') {
    throw new S15Error(
      'IMAGE_ENCODE_FAILED',
      'Image encoding requires OffscreenCanvas or a browser document.',
    );
  }
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context === null) {
    throw new S15Error('IMAGE_ENCODE_FAILED', 'Could not acquire a 2D canvas context.');
  }
  return {
    context,
    encode: () =>
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob === null) {
            reject(new S15Error('IMAGE_ENCODE_FAILED', 'The browser returned a null JPEG blob.'));
          } else {
            resolve(blob);
          }
        }, 'image/jpeg', quality);
      }),
  };
}

/**
Resize and rotate an image 90° counter-clockwise, then encode it as JPEG.
*/
export async function encodeS15Image(
  source: S15ImageSource,
  size: number,
  options: S15ImageOptions = {},
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new RangeError(`Image size must be a positive integer; received ${String(size)}.`);
  }
  const quality = options.quality ?? 0.92;
  validateQuality(quality);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(source);
  } catch (error) {
    throw new S15Error('IMAGE_ENCODE_FAILED', 'Could not decode the supplied image.', {
      cause: error,
    });
  }

  try {
    const target = canvasTarget(size, quality);
    const { context } = target;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.save();
    context.translate(0, size);
    context.rotate(-Math.PI / 2);
    context.drawImage(bitmap, 0, 0, size, size);
    context.restore();

    let blob: Blob;
    try {
      blob = await target.encode();
    } catch (error) {
      if (error instanceof S15Error) {
        throw error;
      }
      throw new S15Error('IMAGE_ENCODE_FAILED', 'The browser could not encode a JPEG.', {
        cause: error,
      });
    }
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    try {
      validateJpeg(jpeg);
    } catch (error) {
      throw new S15Error('INVALID_IMAGE', 'The browser encoder returned invalid JPEG data.', {
        cause: error,
      });
    }
    return jpeg;
  } finally {
    bitmap.close();
  }
}
