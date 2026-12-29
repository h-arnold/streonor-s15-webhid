export const VENDOR_ID = 0x15_00;
export const PRODUCT_ID = 0x30_05;
export const VENDOR_USAGE_PAGE = 0xFF_A0;
export const VENDOR_USAGE = 0x00_01;

export const INPUT_REPORT_SIZE = 512;
export const OUTPUT_REPORT_SIZE = 1024;
export const MAX_JPEG_SIZE = 0xFF_FF;

export const MAIN_KEY_IMAGE_SIZE = 95;
export const STRIP_IMAGE_SIZE = 82;

/**
Physical main-key layout, rows top-to-bottom and columns left-to-right.
*/
export const KEY_LAYOUT = [
  [13, 10, 7, 4, 1],
  [14, 11, 8, 5, 2],
  [15, 12, 9, 6, 3],
] as const;

/**
Display-only strip zones, top-to-bottom.
*/
export const STRIP_KEYS = [16, 17, 18] as const;

export const ALL_WIRE_KEYS = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
] as const;

export const S15_DEVICE_FILTER = Object.freeze({
  vendorId: VENDOR_ID,
  productId: PRODUCT_ID,
  usagePage: VENDOR_USAGE_PAGE,
  usage: VENDOR_USAGE,
});

export interface S15KeyPosition {
  readonly row: number;
  readonly col: number;
  readonly zone: 'main' | 'strip';
}

export interface S15KeyEvent {
  readonly wireKey: number;
  readonly row: number;
  readonly col: number;
  readonly state: 0 | 1;
  readonly pressed: boolean;
}

export function isMainWireKey(wireKey: number): boolean {
  return Number.isSafeInteger(wireKey) && wireKey >= 1 && wireKey <= 15;
}

export function isStripWireKey(wireKey: number): boolean {
  return (STRIP_KEYS as readonly number[]).includes(wireKey);
}

export function assertWireKey(wireKey: number): void {
  if (!Number.isSafeInteger(wireKey) || wireKey < 1 || wireKey > 18) {
    throw new RangeError(`Wire key must be an integer from 1 to 18; received ${String(wireKey)}.`);
  }
}

export function keyForPosition(row: number, col: number): number {
  if (!Number.isSafeInteger(row) || row < 0 || row >= 3) {
    throw new RangeError(`Row must be an integer from 0 to 2; received ${String(row)}.`);
  }
  if (!Number.isSafeInteger(col) || col < 0 || col >= 5) {
    throw new RangeError(`Column must be an integer from 0 to 4; received ${String(col)}.`);
  }
  return (4 - col) * 3 + row + 1;
}

export function positionForKey(wireKey: number): S15KeyPosition {
  assertWireKey(wireKey);
  if (isStripWireKey(wireKey)) {
    return { row: wireKey - 16, col: 5, zone: 'strip' };
  }
  return {
    row: (wireKey - 1) % 3,
    col: 4 - Math.floor((wireKey - 1) / 3),
    zone: 'main',
  };
}

/**
Return the square JPEG size in pixels for a main key or strip zone.
*/
export function imageSizeForKey(wireKey: number): number {
  assertWireKey(wireKey);
  return isStripWireKey(wireKey) ? STRIP_IMAGE_SIZE : MAIN_KEY_IMAGE_SIZE;
}
