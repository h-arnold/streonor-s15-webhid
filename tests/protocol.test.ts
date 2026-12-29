import { describe, expect, it } from 'vitest';
import {
  ALL_WIRE_KEYS,
  KEY_LAYOUT,
  MAIN_KEY_IMAGE_SIZE,
  OUTPUT_REPORT_SIZE,
  STRIP_IMAGE_SIZE,
  STRIP_KEYS,
  imageSizeForKey,
  isMainWireKey,
  isStripWireKey,
  keyForPosition,
  positionForKey,
} from '../src/model.js';
import {
  buildBrightnessReport,
  buildClearReport,
  buildImageBatch,
  buildImageHeaderReport,
  buildKeepAliveReport,
  buildRefreshReport,
  buildWakeReport,
  padReport,
  parseKeyReport,
  validateJpeg,
} from '../src/protocol.js';
import { required } from './fake-hid.js';

const CRT = [0x43, 0x52, 0x54, 0x00, 0x00];
const ACK = [0x41, 0x43, 0x4B, 0x00, 0x00, 0x4F, 0x4B, 0x00, 0x00];

function makeJpeg(length: number): Uint8Array {
  if (length < 4) {
    throw new RangeError('Test JPEGs need at least four bytes.');
  }
  const jpeg = new Uint8Array(length);
  jpeg.fill(0x5A);
  jpeg[0] = 0xFF;
  jpeg[1] = 0xD8;
  jpeg[length - 2] = 0xFF;
  jpeg[length - 1] = 0xD9;
  return jpeg;
}

function makeInput(wireKey: number, state: number, length = 512): Uint8Array {
  const report = new Uint8Array(length);
  report.set(ACK, 0);
  if (length > 9) {
    report[9] = wireKey;
  }
  if (length > 10) {
    report[10] = state;
  }
  return report;
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

describe('S15 model', () => {
  it('maps every physical main-key position in both directions', () => {
    for (const [row, columns] of KEY_LAYOUT.entries()) {
      for (const [col, wireKey] of columns.entries()) {
        expect(keyForPosition(row, col)).toBe(wireKey);
        expect(positionForKey(wireKey)).toEqual({ row, col, zone: 'main' });
        expect(imageSizeForKey(wireKey)).toBe(MAIN_KEY_IMAGE_SIZE);
      }
    }
  });

  it('maps strip zones and their smaller images', () => {
    for (const [index, wireKey] of STRIP_KEYS.entries()) {
      expect(positionForKey(wireKey)).toEqual({ row: index, col: 5, zone: 'strip' });
      expect(imageSizeForKey(wireKey)).toBe(STRIP_IMAGE_SIZE);
    }
  });

  it('classifies every main and strip wire key', () => {
    expect(ALL_WIRE_KEYS).toHaveLength(18);
    expect(ALL_WIRE_KEYS[0]).toBe(1);
    expect(ALL_WIRE_KEYS[17]).toBe(18);
    for (const wireKey of ALL_WIRE_KEYS) {
      expect(isMainWireKey(wireKey)).toBe(wireKey <= 15);
      expect(isStripWireKey(wireKey)).toBe(wireKey >= 16);
    }
    for (const wireKey of [0, 19, 1.5, NaN]) {
      expect(isMainWireKey(wireKey)).toBe(false);
      expect(isStripWireKey(wireKey)).toBe(false);
    }
  });

  it('rejects invalid positions and wire keys', () => {
    for (const key of [0, 19, 1.5, NaN]) {
      expect(() => positionForKey(key)).toThrow(RangeError);
    }
    expect(() => keyForPosition(3, 0)).toThrow(RangeError);
    expect(() => keyForPosition(0, 5)).toThrow(RangeError);
  });
});

describe('CRT output codec', () => {
  it('builds exact padded wake, brightness, clear, refresh, and keep-alive commands', () => {
    const wake = buildWakeReport();
    expect([...wake.subarray(0, 8)]).toEqual([...CRT, 0x44, 0x49, 0x53]);
    expect(wake).toHaveLength(OUTPUT_REPORT_SIZE);
    expect(wake.subarray(8).every((byte) => byte === 0)).toBe(true);

    expect([...buildBrightnessReport(80).subarray(0, 11)]).toEqual([
      ...CRT,
      0x4C,
      0x49,
      0x47,
      0x00,
      0x00,
      80,
    ]);
    expect([...buildClearReport(13).subarray(0, 12)]).toEqual([
      ...CRT,
      0x43,
      0x4C,
      0x45,
      0x00,
      0x00,
      0x00,
      13,
    ]);
    expect(required(buildClearReport(0xFF)[11])).toBe(0xFF);
    expect([...buildRefreshReport().subarray(0, 8)]).toEqual([...CRT, 0x53, 0x54, 0x50]);
    expect([...buildKeepAliveReport().subarray(0, 12)]).toEqual([
      ...CRT,
      0x43,
      0x4F,
      0x4E,
      0x4E,
      0x45,
      0x43,
      0x54,
    ]);
  });

  it('validates brightness and clear keys without integer wrapping', () => {
    for (const percent of [-1, 101, 1.5, NaN]) {
      expect(() => buildBrightnessReport(percent)).toThrow(RangeError);
    }
    for (const key of [0, 19, 1.5, NaN]) {
      expect(() => buildClearReport(key)).toThrow(RangeError);
    }
  });

  it('pads bounded payload views and rejects oversized payloads', () => {
    expect(padReport(new Uint8Array(1023))).toHaveLength(1024);
    expect(padReport(new Uint8Array(1024))).toHaveLength(1024);
    expect(() => padReport(new Uint8Array(1025))).toThrow(RangeError);

    const backing = Uint8Array.from([9, 9, 1, 2, 3, 9]);
    const payload = backing.subarray(2, 5);
    const report = padReport(payload);
    payload[0] = 7;
    expect([...report.subarray(0, 3)]).toEqual([1, 2, 3]);
  });

  it('matches the captured BE16 BAT header', () => {
    const header = buildImageHeaderReport(0x0D, 0x08_7C);
    expect([...header.subarray(0, 13)]).toEqual([
      0x43, 0x52, 0x54, 0x00, 0x00, 0x42, 0x41, 0x54, 0x00, 0x00, 0x08, 0x7C, 0x0D,
    ]);
    expect(header).toHaveLength(1024);
  });

  it('chunks JPEG data without a CRT prefix and pads only the final chunk', () => {
    const jpeg = makeJpeg(2050);
    const reports = buildImageBatch([{ wireKey: 4, jpeg }]);
    expect(reports).toHaveLength(5);
    expect([...required(reports[0]).subarray(10, 13)]).toEqual([0x08, 0x02, 4]);
    expect(required(reports[1]).subarray(0, 1024)).toEqual(jpeg.subarray(0, 1024));
    expect(required(reports[2]).subarray(0, 1024)).toEqual(jpeg.subarray(1024, 2048));
    expect([...required(reports[3]).subarray(0, 2)]).toEqual([...jpeg.subarray(2048)]);
    expect(required(reports[3]).subarray(2).every((byte) => byte === 0)).toBe(true);
    expect([...required(reports[4]).subarray(0, 8)]).toEqual([...CRT, 0x53, 0x54, 0x50]);
  });

  it('does not add an empty chunk at an exact report boundary', () => {
    const reports = buildImageBatch([{ wireKey: 1, jpeg: makeJpeg(1024) }]);
    expect(reports).toHaveLength(3);
    expect(required(reports[1])).toHaveLength(1024);
  });

  it('builds a multi-image batch with one final STP', () => {
    const reports = buildImageBatch([
      { wireKey: 1, jpeg: makeJpeg(8) },
      { wireKey: 16, jpeg: makeJpeg(9) },
    ]);
    expect(reports).toHaveLength(5);
    expect(required(reports[0])[12]).toBe(1);
    expect(required(reports[2])[12]).toBe(16);
    expect([...required(reports[4]).subarray(5, 8)]).toEqual([0x53, 0x54, 0x50]);
  });

  it('enforces JPEG markers and the BE16 size limit', () => {
    expect(() => buildImageBatch([{ wireKey: 1, jpeg: makeJpeg(65_535) }])).not.toThrow();
    expect(() => { validateJpeg(makeJpeg(65_536)); }).toThrow(RangeError);
    expect(() => { validateJpeg(Uint8Array.from([0, 1, 2, 3])); }).toThrow(TypeError);
    const missingEOI = makeJpeg(8);
    missingEOI[7] = 0;
    expect(() => { validateJpeg(missingEOI); }).toThrow(TypeError);
    expect(() => buildImageBatch([])).toThrow(RangeError);
  });

  it('snapshots offset JPEG views before a transaction is queued', () => {
    const jpeg = makeJpeg(8);
    const backing = new Uint8Array(12);
    backing.set(jpeg, 2);
    const bounded = backing.subarray(2, 10);
    const reports = buildImageBatch([{ wireKey: 1, jpeg: bounded }]);
    bounded.fill(0);
    expect(required(reports[1]).subarray(0, 8)).toEqual(jpeg);
  });
});

function parseInput(reportId: number, wireKey: number, state: number, length = 512) {
  return parseKeyReport(reportId, view(makeInput(wireKey, state, length)));
}

describe('key input parser', () => {
  it('parses press and release for every main key', () => {
    for (const [row, columns] of KEY_LAYOUT.entries()) {
      for (const [col, wireKey] of columns.entries()) {
        expect(parseInput(0, wireKey, 1)).toEqual({
          wireKey,
          row,
          col,
          state: 1,
          pressed: true,
        });
        expect(parseInput(0, wireKey, 0)).toEqual({
          wireKey,
          row,
          col,
          state: 0,
          pressed: false,
        });
      }
    }
  });

  it('respects DataView offsets and accepts the 11-byte parser boundary', () => {
    const backing = new Uint8Array(540);
    backing.fill(0xEE);
    backing.set(makeInput(13, 1, 11), 17);
    const bounded = new DataView(backing.buffer, 17, 11);
    expect(parseKeyReport(0, bounded)).toMatchObject({ wireKey: 13, row: 0, col: 0 });
  });

  it('ignores truncated, malformed, unknown, and prefixed reports', () => {
    expect(parseInput(0, 1, 1, 10)).toBeUndefined();
    expect(parseInput(1, 1, 1)).toBeUndefined();
    for (const key of [0, 16, 18, 19, 255]) {
      expect(parseInput(0, key, 1)).toBeUndefined();
    }
    for (const state of [2, 255]) {
      expect(parseInput(0, 1, state)).toBeUndefined();
    }
    const badHeader = makeInput(1, 1);
    badHeader[4] = 1;
    expect(parseKeyReport(0, view(badHeader))).toBeUndefined();
    const prefixed = new Uint8Array(513);
    prefixed.set(makeInput(1, 1), 1);
    expect(parseKeyReport(0, view(prefixed))).toBeUndefined();
  });
});
