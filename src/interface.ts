import { S15Error } from './errors.js';
import {
  INPUT_REPORT_SIZE,
  OUTPUT_REPORT_SIZE,
  PRODUCT_ID,
  VENDOR_ID,
  VENDOR_USAGE,
  VENDOR_USAGE_PAGE,
} from './model.js';

export interface S15DeviceInfo {
  readonly vendorId: number;
  readonly productId: number;
  readonly productName: string;
  readonly usagePage: number;
  readonly usage: number;
  readonly inputReportSize: number;
  readonly outputReportSize: number;
}

export interface S15DeviceCandidate {
  readonly device: HIDDevice;
  readonly info: S15DeviceInfo;
}

function deviceLabel(device: HIDDevice): string {
  const identity = `${device.vendorId.toString(16).padStart(4, '0')}:${device.productId
    .toString(16)
    .padStart(4, '0')}`;
  return `${device.productName || 'HID device'} (${identity})`;
}

function invalidInterface(device: HIDDevice, reason: string): S15Error {
  return new S15Error('INVALID_INTERFACE', `${deviceLabel(device)}: ${reason}`);
}

function hasVendorCollection(device: HIDDevice): boolean {
  return device.collections.some(
    (collection) =>
      collection.usagePage === VENDOR_USAGE_PAGE && collection.usage === VENDOR_USAGE,
  );
}

function zeroReport(
  device: HIDDevice,
  reports: readonly HIDReportInfo[] | undefined,
  kind: 'input' | 'output',
): HIDReportInfo {
  const matches = (reports ?? []).filter((report) => (report.reportId ?? 0) === 0);
  const [report] = matches;
  if (report === undefined || matches.length !== 1) {
    throw invalidInterface(device, `Expected exactly one ${kind} report with report ID zero.`);
  }
  return report;
}

function reportByteLength(device: HIDDevice, report: HIDReportInfo, kind: string): number {
  const items = report.items ?? [];
  if (items.length === 0) {
    throw invalidInterface(device, `The ${kind} report has no descriptor items.`);
  }

  let bits = 0;
  for (const item of items) {
    const { reportSize, reportCount } = item;
    if (
      typeof reportSize !== 'number' ||
      typeof reportCount !== 'number' ||
      !Number.isSafeInteger(reportSize) ||
      !Number.isSafeInteger(reportCount) ||
      reportSize <= 0 ||
      reportCount <= 0
    ) {
      throw invalidInterface(device, `The ${kind} report has invalid size/count metadata.`);
    }
    bits += reportSize * reportCount;
  }

  if (!Number.isSafeInteger(bits) || bits % 8 !== 0) {
    throw invalidInterface(device, `The ${kind} report length is not a whole number of bytes.`);
  }
  return bits / 8;
}

/**
Validate one explicit HIDDevice, including its top-level vendor collection and report sizes.
*/
export function getS15DeviceInfo(device: HIDDevice): S15DeviceInfo {
  if (device.vendorId !== VENDOR_ID || device.productId !== PRODUCT_ID) {
    throw invalidInterface(
      device,
      `Expected USB ${VENDOR_ID.toString(16)}:${PRODUCT_ID.toString(16)}.`,
    );
  }

  const collection = device.collections.find(
    (candidate) =>
      candidate.usagePage === VENDOR_USAGE_PAGE && candidate.usage === VENDOR_USAGE,
  );
  if (collection === undefined) {
    throw invalidInterface(
      device,
      `Top-level usage ${VENDOR_USAGE_PAGE.toString(16)}/${VENDOR_USAGE.toString(16)} was not found.`,
    );
  }

  const inputReport = zeroReport(device, collection.inputReports, 'input');
  const outputReport = zeroReport(device, collection.outputReports, 'output');
  const inputReportSize = reportByteLength(device, inputReport, 'input');
  const outputReportSize = reportByteLength(device, outputReport, 'output');
  if (inputReportSize !== INPUT_REPORT_SIZE) {
    throw invalidInterface(
      device,
      `Expected a ${String(INPUT_REPORT_SIZE)}-byte input report; descriptor declares ${String(inputReportSize)}.`,
    );
  }
  if (outputReportSize !== OUTPUT_REPORT_SIZE) {
    throw invalidInterface(
      device,
      `Expected a ${String(OUTPUT_REPORT_SIZE)}-byte output report; descriptor declares ${String(outputReportSize)}.`,
    );
  }

  return Object.freeze({
    vendorId: device.vendorId,
    productId: device.productId,
    productName: device.productName,
    usagePage: VENDOR_USAGE_PAGE,
    usage: VENDOR_USAGE,
    inputReportSize,
    outputReportSize,
  });
}

/**
Find all usable vendor interfaces; keyboard and unrelated interfaces are ignored.
*/
export function findS15Devices(devices: readonly HIDDevice[]): S15DeviceCandidate[] {
  const candidates: S15DeviceCandidate[] = [];
  for (const device of devices) {
    if (
      device.vendorId !== VENDOR_ID ||
      device.productId !== PRODUCT_ID ||
      !hasVendorCollection(device)
    ) {
      continue;
    }
    candidates.push({ device, info: getS15DeviceInfo(device) });
  }
  return candidates;
}

export function selectS15Device(
  devices: readonly HIDDevice[],
): S15DeviceCandidate | undefined {
  const candidates = findS15Devices(devices);
  if (candidates.length > 1) {
    throw new S15Error(
      'AMBIGUOUS_DEVICE',
      `Found ${String(candidates.length)} Streonor S15 vendor interfaces. Use StreonorS15.list() and open(device) to choose one explicitly.`,
    );
  }
  return candidates[0];
}

function webHIDUnavailable(): S15Error {
  return new S15Error(
    'WEBHID_UNAVAILABLE',
    'WebHID is unavailable. Use desktop Chromium in a secure context (HTTPS or localhost).',
  );
}

export function resolveHID(hid?: HID): HID {
  if (hid !== undefined) {
    return hid;
  }
  if (typeof navigator === 'undefined') {
    throw webHIDUnavailable();
  }
  const browserHID = (navigator as Partial<Navigator>).hid;
  if (browserHID === undefined) {
    throw webHIDUnavailable();
  }
  return browserHID;
}
