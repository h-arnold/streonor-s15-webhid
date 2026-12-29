import {
  MAX_JPEG_SIZE,
  OUTPUT_REPORT_SIZE,
  isMainWireKey,
  positionForKey,
} from './model.js';
import type { S15KeyEvent } from './model.js';

const CRT_PREFIX = [0x43, 0x52, 0x54, 0x00, 0x00] as const;
const ACK_HEADER = [0x41, 0x43, 0x4B, 0x00, 0x00, 0x4F, 0x4B, 0x00, 0x00] as const;

export interface S15JpegImage {
  readonly wireKey: number;
  readonly jpeg: Uint8Array;
}

export function padReport(payload: Uint8Array): Uint8Array<ArrayBuffer> {
  if (payload.byteLength > OUTPUT_REPORT_SIZE) {
    throw new RangeError(
      `Payload of ${String(payload.byteLength)} bytes exceeds the ${String(OUTPUT_REPORT_SIZE)}-byte output report.`,
    );
  }
  const report = new Uint8Array(OUTPUT_REPORT_SIZE);
  report.set(new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength));
  return report;
}

function command(
  name: readonly number[],
  parameters: readonly number[] = [],
): Uint8Array<ArrayBuffer> {
  return padReport(Uint8Array.from([...CRT_PREFIX, ...name, ...parameters]));
}

export function buildWakeReport(): Uint8Array<ArrayBuffer> {
  return command([0x44, 0x49, 0x53]);
}

export function buildBrightnessReport(percent: number): Uint8Array<ArrayBuffer> {
  if (!Number.isSafeInteger(percent) || percent < 0 || percent > 100) {
    throw new RangeError(
      `Brightness must be an integer from 0 to 100; received ${String(percent)}.`,
    );
  }
  return command([0x4C, 0x49, 0x47, 0x00, 0x00], [percent]);
}

export function buildClearReport(wireKey: number): Uint8Array<ArrayBuffer> {
  if (wireKey !== 0xFF && (!Number.isSafeInteger(wireKey) || wireKey < 1 || wireKey > 18)) {
    throw new RangeError(`Clear key must be from 1 to 18 or 0xff; received ${String(wireKey)}.`);
  }
  return command([0x43, 0x4C, 0x45, 0x00, 0x00, 0x00], [wireKey]);
}

export function buildRefreshReport(): Uint8Array<ArrayBuffer> {
  return command([0x53, 0x54, 0x50]);
}

export function buildKeepAliveReport(): Uint8Array<ArrayBuffer> {
  return command([0x43, 0x4F, 0x4E, 0x4E, 0x45, 0x43, 0x54]);
}

export function validateJpeg(jpeg: Uint8Array): void {
  if (jpeg.byteLength < 4 || jpeg.byteLength > MAX_JPEG_SIZE) {
    throw new RangeError(`JPEG length must be from 4 to ${String(MAX_JPEG_SIZE)} bytes.`);
  }
  if (jpeg[0] !== 0xFF || jpeg[1] !== 0xD8) {
    throw new TypeError('JPEG data must start with the SOI marker (ff d8).');
  }
  if (jpeg[jpeg.byteLength - 2] !== 0xFF || jpeg[jpeg.byteLength - 1] !== 0xD9) {
    throw new TypeError('JPEG data must end with the EOI marker (ff d9).');
  }
}

export function buildImageHeaderReport(
  wireKey: number,
  jpegLength: number,
): Uint8Array<ArrayBuffer> {
  if (!Number.isSafeInteger(wireKey) || wireKey < 1 || wireKey > 18) {
    throw new RangeError(`Wire key must be an integer from 1 to 18; received ${String(wireKey)}.`);
  }
  if (!Number.isSafeInteger(jpegLength) || jpegLength < 1 || jpegLength > MAX_JPEG_SIZE) {
    throw new RangeError(
      `JPEG length must fit an unsigned 16-bit value; received ${String(jpegLength)}.`,
    );
  }
  return padReport(
    Uint8Array.from([
      ...CRT_PREFIX,
      0x42,
      0x41,
      0x54,
      0x00,
      0x00,
      (jpegLength >>> 8) & 0xFF,
      jpegLength & 0xFF,
      wireKey,
    ]),
  );
}

/**
Build a complete BAT/chunk/STP transaction, copying all caller-owned bytes.
*/
export function buildImageBatch(
  images: readonly S15JpegImage[],
): Uint8Array<ArrayBuffer>[] {
  if (images.length === 0) {
    throw new RangeError('An image batch must contain at least one image.');
  }

  const reports: Uint8Array<ArrayBuffer>[] = [];
  for (const { wireKey, jpeg } of images) {
    validateJpeg(jpeg);
    reports.push(buildImageHeaderReport(wireKey, jpeg.byteLength));
    for (let offset = 0; offset < jpeg.byteLength; offset += OUTPUT_REPORT_SIZE) {
      reports.push(padReport(jpeg.subarray(offset, offset + OUTPUT_REPORT_SIZE)));
    }
  }
  reports.push(buildRefreshReport());
  return reports;
}

/**
Parse one bounded WebHID input report; malformed and unsupported reports are ignored.
*/
export function parseKeyReport(reportId: number, data: DataView): S15KeyEvent | undefined {
  if (reportId !== 0 || data.byteLength < 11) {
    return undefined;
  }

  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  for (const [index, expected] of ACK_HEADER.entries()) {
    if (bytes[index] !== expected) {
      return undefined;
    }
  }

  const wireKey = bytes[9];
  const state = bytes[10];
  if (
    wireKey === undefined ||
    !isMainWireKey(wireKey) ||
    (state !== 0 && state !== 1)
  ) {
    return undefined;
  }

  const position = positionForKey(wireKey);
  return {
    wireKey,
    row: position.row,
    col: position.col,
    state,
    pressed: state === 1,
  };
}
