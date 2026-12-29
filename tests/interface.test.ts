import { afterEach, describe, expect, it, vi } from 'vitest';
import { S15Error } from '../src/errors.js';
import {
  findS15Devices,
  getS15DeviceInfo,
  resolveHID,
  selectS15Device,
} from '../src/interface.js';
import {
  PRODUCT_ID,
  VENDOR_ID,
  VENDOR_USAGE,
  VENDOR_USAGE_PAGE,
} from '../src/model.js';
import {
  FakeHID,
  FakeHIDDevice,
  createKeyboardDevice,
  createVendorDevice,
  makeKeyboardCollection,
  makeVendorCollection,
} from './fake-hid.js';

function caught(operation: () => unknown): unknown {
  try {
    operation();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the operation to throw.');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('WebHID interface selection', () => {
  it('uses injected or browser HID and reports unavailable WebHID', () => {
    const hid = new FakeHID().asHID();
    expect(resolveHID(hid)).toBe(hid);
    vi.stubGlobal('navigator', { hid });
    expect(resolveHID()).toBe(hid);
    vi.stubGlobal('navigator', {});
    expect(caught(() => resolveHID())).toMatchObject({ code: 'WEBHID_UNAVAILABLE' });
  });

  it('validates identity, top-level usage, and descriptor-derived report sizes', () => {
    const device = createVendorDevice();
    expect(getS15DeviceInfo(device.asHIDDevice())).toEqual({
      vendorId: VENDOR_ID,
      productId: PRODUCT_ID,
      productName: 'HOTSPOTEKUSB HID DEMO',
      usagePage: VENDOR_USAGE_PAGE,
      usage: VENDOR_USAGE,
      inputReportSize: 512,
      outputReportSize: 1024,
    });
  });

  it('selects the vendor interface even when the keyboard is first', () => {
    const keyboard = createKeyboardDevice();
    const vendor = createVendorDevice();
    const selected = selectS15Device([keyboard.asHIDDevice(), vendor.asHIDDevice()]);
    expect(selected?.device).toBe(vendor.asHIDDevice());
    expect(findS15Devices([keyboard.asHIDDevice(), vendor.asHIDDevice()])).toHaveLength(1);
  });

  it('ignores unrelated USB identities', () => {
    const other = new FakeHIDDevice(0x12_34, 0x56_78);
    expect(selectS15Device([other.asHIDDevice()])).toBeUndefined();
    expect(caught(() => getS15DeviceInfo(other.asHIDDevice()))).toMatchObject({
      code: 'INVALID_INTERFACE',
    });
  });

  it('does not accept a vendor usage nested below another top-level collection', () => {
    const keyboard = makeKeyboardCollection();
    keyboard.children = [makeVendorCollection()];
    const device = new FakeHIDDevice(VENDOR_ID, PRODUCT_ID, 'Nested', [keyboard]);
    expect(caught(() => getS15DeviceInfo(device.asHIDDevice()))).toMatchObject({
      code: 'INVALID_INTERFACE',
    });
  });

  it('sums split report items when calculating byte lengths', () => {
    const collection = makeVendorCollection();
    collection.inputReports = [
      { reportId: 0, items: [{ reportSize: 8, reportCount: 256 }, { reportSize: 8, reportCount: 256 }] },
    ];
    collection.outputReports = [
      { reportId: 0, items: [{ reportSize: 4, reportCount: 1024 }, { reportSize: 4, reportCount: 1024 }] },
    ];
    const device = new FakeHIDDevice(VENDOR_ID, PRODUCT_ID, 'Split', [collection]);
    expect(getS15DeviceInfo(device.asHIDDevice())).toMatchObject({
      inputReportSize: 512,
      outputReportSize: 1024,
    });
  });

  it('rejects wrong report IDs, lengths, and missing or invalid metadata', () => {
    const cases = [
      makeVendorCollection(512, 1024, 1),
      makeVendorCollection(511, 1024),
      makeVendorCollection(512, 1023),
      { ...makeVendorCollection(), inputReports: [{ reportId: 0, items: [] }] },
      { ...makeVendorCollection(), outputReports: [] },
      {
        ...makeVendorCollection(),
        inputReports: [{ reportId: 0, items: [{ reportSize: 1, reportCount: 511 }] }],
      },
      {
        ...makeVendorCollection(),
        outputReports: [{ reportId: 0, items: [{ reportSize: 8, reportCount: 0 }] }],
      },
    ];
    for (const [index, collection] of cases.entries()) {
      const device = new FakeHIDDevice(VENDOR_ID, PRODUCT_ID, `Invalid ${String(index)}`, [collection]);
      expect(caught(() => getS15DeviceInfo(device.asHIDDevice()))).toMatchObject({
        code: 'INVALID_INTERFACE',
      });
    }
  });

  it('rejects missing collections and ambiguous multiple decks', () => {
    const missing = new FakeHIDDevice(VENDOR_ID, PRODUCT_ID, 'Missing', []);
    expect(caught(() => getS15DeviceInfo(missing.asHIDDevice()))).toBeInstanceOf(S15Error);
    const first = createVendorDevice('Deck A');
    const second = createVendorDevice('Deck B');
    expect(
      caught(() => selectS15Device([first.asHIDDevice(), second.asHIDDevice()])),
    ).toMatchObject({ code: 'AMBIGUOUS_DEVICE' });
  });
});
