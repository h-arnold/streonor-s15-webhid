import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeS15Image } from '../src/image.js';

const JPEG = Uint8Array.from([0xFF, 0xD8, 0xFF, 0xD9]);

type Encoder = (options: unknown) => Promise<Blob>;

function makeContext() {
  return {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    save: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    drawImage: vi.fn(),
    restore: vi.fn(),
  };
}

type FakeContext = ReturnType<typeof makeContext>;

const browserNull = JSON.parse('null') as unknown;

function jpegBlob(bytes: Uint8Array<ArrayBuffer> = JPEG): Blob {
  return new Blob([bytes], { type: 'image/jpeg' });
}

function stubBitmap() {
  const bitmap = { close: vi.fn() };
  const create = vi.fn(() => Promise.resolve(bitmap));
  vi.stubGlobal('createImageBitmap', create);
  return { bitmap, create };
}

function stubOffscreen(context: unknown, encode: Encoder) {
  const constructorSpy = vi.fn();
  const getContext = vi.fn();
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(width: number, height: number) {
      constructorSpy(width, height);
    }

    getContext(type: string) {
      getContext(type);
      return context;
    }

    convertToBlob(options: unknown) {
      return encode(options);
    }
  });
  return { constructorSpy, getContext };
}

function stubDocument(context: FakeContext, blob: unknown) {
  const toBlob = vi.fn((callback: (value: unknown) => void) => {
    callback(blob);
  });
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => context),
    toBlob,
  };
  const createElement = vi.fn(() => canvas);
  vi.stubGlobal('OffscreenCanvas', undefined);
  vi.stubGlobal('document', { createElement });
  return { canvas, createElement, toBlob };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('browser image encoding', () => {
  it('resizes, rotates counter-clockwise, encodes, and closes the bitmap', async () => {
    const context = makeContext();
    const encode = vi.fn(() => Promise.resolve(jpegBlob()));
    const { constructorSpy, getContext } = stubOffscreen(context, encode);
    const { bitmap, create } = stubBitmap();
    const source = new Blob(['source']);

    const result = await encodeS15Image(source, 95);

    expect(result).toEqual(JPEG);
    expect(create).toHaveBeenCalledWith(source);
    expect(constructorSpy).toHaveBeenCalledWith(95, 95);
    expect(getContext).toHaveBeenCalledWith('2d');
    expect(context.imageSmoothingEnabled).toBe(true);
    expect(context.imageSmoothingQuality).toBe('high');
    expect(context.save).toHaveBeenCalledTimes(1);
    expect(context.translate).toHaveBeenCalledWith(0, 95);
    expect(context.rotate).toHaveBeenCalledWith(-Math.PI / 2);
    expect(context.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 95, 95);
    expect(context.restore).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledWith({ type: 'image/jpeg', quality: 0.92 });
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('honors the requested size and JPEG quality', async () => {
    const context = makeContext();
    const encode = vi.fn(() => Promise.resolve(jpegBlob()));
    const { constructorSpy } = stubOffscreen(context, encode);
    stubBitmap();

    await encodeS15Image(new Blob(['source']), 82, { quality: 0.8 });

    expect(constructorSpy).toHaveBeenCalledWith(82, 82);
    expect(context.translate).toHaveBeenCalledWith(0, 82);
    expect(context.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 82, 82);
    expect(encode).toHaveBeenCalledWith({ type: 'image/jpeg', quality: 0.8 });
  });

  it('rejects invalid sizes and quality before decoding', async () => {
    const { create } = stubBitmap();
    const source = new Blob(['source']);

    await expect(encodeS15Image(source, 0)).rejects.toThrow(RangeError);
    await expect(encodeS15Image(source, 95, { quality: -0.1 })).rejects.toThrow(RangeError);
    await expect(encodeS15Image(source, 95, { quality: 1.1 })).rejects.toThrow(RangeError);
    await expect(encodeS15Image(source, 95, { quality: NaN })).rejects.toThrow(RangeError);
    expect(create).not.toHaveBeenCalled();
  });

  it('wraps decode failures and preserves their cause', async () => {
    const failure = new Error('decode failed');
    vi.stubGlobal('createImageBitmap', vi.fn(() => Promise.reject(failure)));

    await expect(encodeS15Image(new Blob(['source']), 95)).rejects.toMatchObject({
      name: 'S15Error',
      code: 'IMAGE_ENCODE_FAILED',
      cause: failure,
    });
  });

  it('closes the bitmap when canvas context acquisition fails', async () => {
    const encode = vi.fn(() => Promise.resolve(jpegBlob()));
    stubOffscreen(browserNull, encode);
    const { bitmap } = stubBitmap();

    await expect(encodeS15Image(new Blob(['source']), 95)).rejects.toMatchObject({
      code: 'IMAGE_ENCODE_FAILED',
    });
    expect(encode).not.toHaveBeenCalled();
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('wraps encoder failures and closes the bitmap', async () => {
    const context = makeContext();
    const failure = new Error('encode failed');
    const encode = vi.fn(() => Promise.reject(failure));
    stubOffscreen(context, encode);
    const { bitmap } = stubBitmap();

    await expect(encodeS15Image(new Blob(['source']), 95)).rejects.toMatchObject({
      code: 'IMAGE_ENCODE_FAILED',
      cause: failure,
    });
    expect(context.restore).toHaveBeenCalledTimes(1);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid encoder output and closes the bitmap', async () => {
    const context = makeContext();
    const invalid = Uint8Array.from([1, 2, 3, 4]);
    const encode = vi.fn(() => Promise.resolve(jpegBlob(invalid)));
    stubOffscreen(context, encode);
    const { bitmap } = stubBitmap();

    await expect(encodeS15Image(new Blob(['source']), 95)).rejects.toMatchObject({
      code: 'INVALID_IMAGE',
    });
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('falls back to a document canvas when OffscreenCanvas is unavailable', async () => {
    const context = makeContext();
    const { canvas, createElement, toBlob } = stubDocument(context, jpegBlob());
    const { bitmap } = stubBitmap();

    const result = await encodeS15Image(new Blob(['source']), 95);

    expect(result).toEqual(JPEG);
    expect(createElement).toHaveBeenCalledWith('canvas');
    expect(canvas.width).toBe(95);
    expect(canvas.height).toBe(95);
    expect(canvas.getContext).toHaveBeenCalledWith('2d');
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.92);
    expect(context.rotate).toHaveBeenCalledWith(-Math.PI / 2);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('rejects a null document canvas blob and closes the bitmap', async () => {
    const context = makeContext();
    stubDocument(context, browserNull);
    const { bitmap } = stubBitmap();

    await expect(encodeS15Image(new Blob(['source']), 95)).rejects.toMatchObject({
      code: 'IMAGE_ENCODE_FAILED',
    });
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('reports when no browser canvas target is available', async () => {
    vi.stubGlobal('OffscreenCanvas', undefined);
    vi.stubGlobal('document', undefined);
    const { bitmap } = stubBitmap();

    await expect(encodeS15Image(new Blob(['source']), 95)).rejects.toMatchObject({
      code: 'IMAGE_ENCODE_FAILED',
      message: 'Image encoding requires OffscreenCanvas or a browser document.',
    });
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });
});
