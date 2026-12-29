import { vi } from 'vitest';
import {
  PRODUCT_ID,
  VENDOR_ID,
  VENDOR_USAGE,
  VENDOR_USAGE_PAGE,
} from '../src/model.js';

export function makeReport(byteLength: number, reportId = 0): HIDReportInfo {
  return { reportId, items: [{ reportSize: 8, reportCount: byteLength }] };
}

export function makeVendorCollection(
  inputSize = 512,
  outputSize = 1024,
  reportId = 0,
): HIDCollectionInfo {
  return {
    usagePage: VENDOR_USAGE_PAGE,
    usage: VENDOR_USAGE,
    type: 1,
    children: [],
    inputReports: [makeReport(inputSize, reportId)],
    outputReports: [makeReport(outputSize, reportId)],
    featureReports: [],
  };
}

export function makeKeyboardCollection(): HIDCollectionInfo {
  return {
    usagePage: 0x01,
    usage: 0x06,
    type: 1,
    children: [],
    inputReports: [makeReport(8)],
    outputReports: [makeReport(1)],
    featureReports: [],
  };
}

export class FakeHIDDevice extends EventTarget {
  private isOpen = false;

  readonly vendorId: number;
  readonly productId: number;
  readonly productName: string;
  readonly collections: HIDCollectionInfo[];
  readonly open = vi.fn<() => Promise<void>>();
  readonly close = vi.fn<() => Promise<void>>();
  readonly sendReport = vi.fn<(reportId: number, data: BufferSource) => Promise<void>>();

  constructor(
    vendorId = VENDOR_ID,
    productId = PRODUCT_ID,
    productName = 'HOTSPOTEKUSB HID DEMO',
    collections: HIDCollectionInfo[] = [makeVendorCollection()],
  ) {
    super();
    this.vendorId = vendorId;
    this.productId = productId;
    this.productName = productName;
    this.collections = collections;
    this.open.mockImplementation(() => {
      this.isOpen = true;
      return Promise.resolve();
    });
    this.close.mockImplementation(() => {
      this.isOpen = false;
      return Promise.resolve();
    });
    this.sendReport.mockResolvedValue(undefined);
  }

  get opened(): boolean {
    return this.isOpen;
  }

  asHIDDevice(): HIDDevice {
    return this as unknown as HIDDevice;
  }

  setOpened(isOpened: boolean): void {
    this.isOpen = isOpened;
  }

  emitInput(reportId: number, data: DataView): void {
    const event = new Event('inputreport');
    Object.assign(event, { device: this.asHIDDevice(), reportId, data });
    this.dispatchEvent(event);
  }
}

export class FakeHID extends EventTarget {
  private devices: HIDDevice[];

  readonly requestDevice = vi.fn<(options?: HIDDeviceRequestOptions) => Promise<HIDDevice[]>>();
  readonly getDevices = vi.fn<() => Promise<HIDDevice[]>>();

  constructor(devices: readonly HIDDevice[] = []) {
    super();
    this.devices = [...devices];
    this.requestDevice.mockImplementation(() => Promise.resolve([...this.devices]));
    this.getDevices.mockImplementation(() => Promise.resolve([...this.devices]));
  }

  asHID(): HID {
    return this as unknown as HID;
  }

  setDevices(devices: readonly HIDDevice[]): void {
    this.devices = [...devices];
  }

  emitConnect(device: HIDDevice): void {
    const event = new Event('connect');
    Object.assign(event, { device });
    this.dispatchEvent(event);
  }

  emitDisconnect(device: HIDDevice): void {
    const event = new Event('disconnect');
    Object.assign(event, { device });
    this.dispatchEvent(event);
  }
}

export function createVendorDevice(productName = 'HOTSPOTEKUSB HID DEMO'): FakeHIDDevice {
  return new FakeHIDDevice(VENDOR_ID, PRODUCT_ID, productName);
}

export function createKeyboardDevice(): FakeHIDDevice {
  return new FakeHIDDevice(VENDOR_ID, PRODUCT_ID, 'Boot keyboard', [makeKeyboardCollection()]);
}

export function required<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('Expected a value to be present.');
  }
  return value;
}

export function bufferBytes(data: BufferSource): Uint8Array {
  return ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
}

function uninitializedResolve(): void {
  throw new Error('Deferred resolve was not initialized.');
}

function uninitializedReject(error: unknown): void {
  throw error;
}

export interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

export function createDeferred(): Deferred {
  let resolve = uninitializedResolve;
  let reject = uninitializedReject;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = () => { resolvePromise(); };
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

export async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
