import { describe, expect, it } from 'vitest';
import manifest from '../package.json';
import * as publicEntry from '../src/index.js';

describe('package metadata and public entry', () => {
  it('loads the real public API and exposes ESM dist metadata', () => {
    expect(publicEntry.StreonorS15).toBeTypeOf('function');
    expect(publicEntry.S15Error).toBeTypeOf('function');
    expect(publicEntry.S15TransportError).toBeTypeOf('function');
    expect(publicEntry.getS15DeviceInfo).toBeTypeOf('function');
    expect(publicEntry.parseKeyReport).toBeTypeOf('function');
    expect(publicEntry.S15_DEVICE_FILTER).toEqual({
      vendorId: 0x15_00,
      productId: 0x30_05,
      usagePage: 0xFF_A0,
      usage: 1,
    });
    expect(publicEntry.KEY_LAYOUT).toHaveLength(3);
    expect(publicEntry.ALL_WIRE_KEYS).toHaveLength(18);

    expect(manifest.name).toBe('@h-arnold/streonor-s15-webhid');
    expect(manifest.type).toBe('module');
    expect(manifest.files).toEqual(['dist']);
    expect(manifest.sideEffects).toBe(false);
    expect(manifest.exports['.'].types).toBe('./dist/index.d.ts');
    expect(manifest.exports['.'].import).toBe('./dist/index.js');
    expect(manifest.engines.node).toBe('>=26.15.1');
  });
});
