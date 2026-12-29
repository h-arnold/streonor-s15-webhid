import { describe, expect, it, vi } from 'vitest';
import { StreonorS15 } from '../src/device.js';
import type { S15DeckSnapshot } from '../src/device.js';
import {
  FakeHID,
  bufferBytes,
  createDeferred,
  createVendorDevice,
  flushPromises,
  required,
} from './fake-hid.js';
import type { FakeHIDDevice } from './fake-hid.js';

interface SentReport {
  readonly reportId: number;
  readonly data: Uint8Array;
}

function makeJpeg(length: number, fill = 0x5A): Uint8Array {
  if (length < 4) {
    throw new RangeError('Test JPEGs need at least four bytes.');
  }
  const jpeg = new Uint8Array(length);
  jpeg.fill(fill);
  jpeg[0] = 0xFF;
  jpeg[1] = 0xD8;
  jpeg[length - 2] = 0xFF;
  jpeg[length - 1] = 0xD9;
  return jpeg;
}

function makeInput(wireKey: number, state: number): DataView {
  const bytes = new Uint8Array(512);
  bytes.set([0x41, 0x43, 0x4B, 0x00, 0x00, 0x4F, 0x4B, 0x00, 0x00], 0);
  bytes[9] = wireKey;
  bytes[10] = state;
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

async function openDeck() {
  const device = createVendorDevice();
  const hid = new FakeHID([device.asHIDDevice()]);
  const deck = await StreonorS15.open(device.asHIDDevice(), hid.asHID());
  return { deck, device, hid };
}

function sentReports(device: FakeHIDDevice): SentReport[] {
  return device.sendReport.mock.calls.map(([reportId, data]) => ({
    reportId,
    data: bufferBytes(data),
  }));
}

function reportData(reports: readonly SentReport[], index: number): Uint8Array {
  return required(reports[index]).data;
}

function command(report: Uint8Array): number[] {
  return [...report.subarray(5, 8)];
}

const DIS = [0x44, 0x49, 0x53];
const STP = [0x53, 0x54, 0x50];
const BAT = [0x42, 0x41, 0x54];
const CLE = [0x43, 0x4C, 0x45];

describe('deck snapshots', () => {
  it('captures sorted defensive copies and tracks individual and full clears', async () => {
    const { deck } = await openDeck();
    expect(deck.captureSnapshot()).toEqual({ brightness: undefined, images: [] });

    const first = makeJpeg(8, 0x11);
    const sixteenth = makeJpeg(9, 0x22);
    const expectedFirst = first.slice();
    const expectedSixteenth = sixteenth.slice();
    await deck.setBrightness(65);
    await deck.setKeyJpgs([
      { wireKey: 16, jpeg: sixteenth },
      { wireKey: 1, jpeg: first },
    ]);
    first.fill(0);
    sixteenth.fill(0);

    const captured = deck.captureSnapshot();
    expect(captured.brightness).toBe(65);
    expect(captured.images.map(({ wireKey }) => wireKey)).toEqual([1, 16]);
    expect(required(captured.images[0]).jpeg).toEqual(expectedFirst);
    expect(required(captured.images[1]).jpeg).toEqual(expectedSixteenth);

    required(captured.images[0]).jpeg.fill(0);
    expect(required(deck.captureSnapshot().images[0]).jpeg).toEqual(expectedFirst);

    await deck.clearKey(1);
    expect(deck.captureSnapshot().images.map(({ wireKey }) => wireKey)).toEqual([16]);
    await deck.clearAll();
    expect(deck.captureSnapshot()).toEqual({ brightness: 65, images: [] });
    await deck.close();
  });

  it('restores initialization and images in one ordered batch', async () => {
    const { deck, device } = await openDeck();
    const first = makeJpeg(8, 0x11);
    const second = makeJpeg(9, 0x22);
    await deck.setBrightness(65);
    await deck.setKeyJpgs([
      { wireKey: 2, jpeg: second },
      { wireKey: 1, jpeg: first },
    ]);
    const snapshot = deck.captureSnapshot();
    await deck.clearAll();
    device.sendReport.mockClear();

    await deck.restoreSnapshot(snapshot);

    const reports = sentReports(device);
    expect(reports).toHaveLength(9);
    for (const { reportId, data } of reports) {
      expect(reportId).toBe(0);
      expect(data).toHaveLength(1024);
    }
    expect(command(reportData(reports, 0))).toEqual(DIS);
    expect(command(reportData(reports, 1))).toEqual([0x4C, 0x49, 0x47]);
    expect(reportData(reports, 1)[10]).toBe(65);
    expect(command(reportData(reports, 2))).toEqual(CLE);
    expect(reportData(reports, 2)[11]).toBe(0xFF);
    expect(command(reportData(reports, 3))).toEqual(STP);
    expect(command(reportData(reports, 4))).toEqual(BAT);
    expect(reportData(reports, 4)[12]).toBe(1);
    expect(reportData(reports, 5).subarray(0, first.length)).toEqual(first);
    expect(command(reportData(reports, 6))).toEqual(BAT);
    expect(reportData(reports, 6)[12]).toBe(2);
    expect(reportData(reports, 7).subarray(0, second.length)).toEqual(second);
    expect(command(reportData(reports, 8))).toEqual(STP);
    expect(deck.captureSnapshot()).toEqual(snapshot);
    await deck.close();
  });

  it('uses fallback brightness only when the snapshot has none', async () => {
    const { deck, device } = await openDeck();
    await deck.restoreSnapshot({ brightness: undefined, images: [] }, 37);

    const reports = sentReports(device);
    expect(reports).toHaveLength(4);
    expect(reportData(reports, 1)[10]).toBe(37);
    expect(deck.captureSnapshot()).toEqual({ brightness: 37, images: [] });
    await deck.close();
  });

  it('defaults to brightness 80 and preserves a saved brightness of zero', async () => {
    const { deck, device } = await openDeck();
    await deck.restoreSnapshot({ brightness: undefined, images: [] });
    expect(reportData(sentReports(device), 1)[10]).toBe(80);

    await deck.setBrightness(0);
    device.sendReport.mockClear();
    const zeroBrightness = deck.captureSnapshot();
    await deck.restoreSnapshot(zeroBrightness, 37);

    expect(reportData(sentReports(device), 1)[10]).toBe(0);
    expect(deck.captureSnapshot().brightness).toBe(0);
    await deck.close();
  });

  it('uses the last image write and ignores wake and refresh', async () => {
    const { deck } = await openDeck();
    const replacement = makeJpeg(8, 0x33);
    await deck.setKeyJpeg(1, makeJpeg(8, 0x11));
    await deck.setKeyJpeg(1, replacement);

    const beforeIdleCommands = deck.captureSnapshot();
    expect(beforeIdleCommands.images).toHaveLength(1);
    expect(required(beforeIdleCommands.images[0]).jpeg).toEqual(replacement);
    await deck.wake();
    await deck.refresh();
    expect(deck.captureSnapshot()).toEqual(beforeIdleCommands);
    await deck.close();
  });

  it('does not expose a pending image until its final report succeeds', async () => {
    const { deck, device } = await openDeck();
    await deck.setKeyJpeg(1, makeJpeg(8, 0x11));
    const previous = deck.captureSnapshot();
    device.sendReport.mockClear();
    const gate = createDeferred();
    device.sendReport.mockImplementationOnce(() => Promise.resolve());
    device.sendReport.mockImplementationOnce(() => Promise.resolve());
    device.sendReport.mockImplementationOnce(() => gate.promise);

    const pending = deck.setKeyJpeg(2, makeJpeg(8, 0x22));
    await vi.waitFor(() => {
      expect(device.sendReport).toHaveBeenCalledTimes(3);
    });
    expect(deck.captureSnapshot()).toEqual(previous);

    gate.resolve();
    await pending;
    expect(deck.captureSnapshot().images.map(({ wireKey }) => wireKey)).toEqual([1, 2]);
    await deck.close();
  });

  it('copies snapshot images while earlier work is blocked', async () => {
    const { deck, device } = await openDeck();
    const gate = createDeferred();
    device.sendReport.mockImplementationOnce(() => gate.promise);
    const wakePromise = deck.wake();
    await flushPromises();

    const jpeg = makeJpeg(8, 0x33);
    const expected = jpeg.slice();
    const snapshot: S15DeckSnapshot = {
      brightness: 65,
      images: [{ wireKey: 1, jpeg }],
    };
    const restorePromise = deck.restoreSnapshot(snapshot);
    jpeg.fill(0);
    gate.resolve();
    await wakePromise;
    await restorePromise;

    const reports = sentReports(device);
    expect(reports).toHaveLength(8);
    expect(command(reportData(reports, 0))).toEqual(DIS);
    expect(command(reportData(reports, 1))).toEqual(DIS);
    expect(reportData(reports, 6).subarray(0, expected.length)).toEqual(expected);
    expect(required(deck.captureSnapshot().images[0]).jpeg).toEqual(expected);
    await deck.close();
  });

  it('does not interleave later commands inside restoration', async () => {
    const { deck, device } = await openDeck();
    const gate = createDeferred();
    device.sendReport.mockImplementationOnce(() => gate.promise);
    const snapshot: S15DeckSnapshot = {
      brightness: 65,
      images: [{ wireKey: 1, jpeg: makeJpeg(8) }],
    };

    const restorePromise = deck.restoreSnapshot(snapshot);
    await flushPromises();
    expect(device.sendReport).toHaveBeenCalledTimes(1);
    const wakePromise = deck.wake();
    await flushPromises();
    expect(device.sendReport).toHaveBeenCalledTimes(1);

    gate.resolve();
    await restorePromise;
    await wakePromise;
    const reports = sentReports(device);
    expect(reports).toHaveLength(8);
    expect(command(reportData(reports, 6))).toEqual(STP);
    expect(command(reportData(reports, 7))).toEqual(DIS);
    await deck.close();
  });

  it('preflights invalid restoration without writing or changing state', async () => {
    const { deck, device } = await openDeck();
    await expect(
      deck.restoreSnapshot({ brightness: 101, images: [] }),
    ).rejects.toThrow(RangeError);
    await expect(
      deck.restoreSnapshot({
        brightness: 65,
        images: [{ wireKey: 99, jpeg: makeJpeg(8) }],
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      deck.restoreSnapshot({
        brightness: 65,
        images: [{ wireKey: 1, jpeg: Uint8Array.from([1, 2, 3, 4]) }],
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      deck.restoreSnapshot({ brightness: undefined, images: [] }, 101),
    ).rejects.toThrow(RangeError);

    expect(device.sendReport).not.toHaveBeenCalled();
    expect(deck.state).toBe('open');
    expect(deck.captureSnapshot()).toEqual({ brightness: undefined, images: [] });
    await deck.close();
  });

  it('preserves the previous snapshot and faults when a restore write fails', async () => {
    const { deck, device } = await openDeck();
    const backgroundErrors = vi.fn();
    deck.onError(backgroundErrors);
    await deck.setBrightness(65);
    await deck.setKeyJpeg(1, makeJpeg(8, 0x11));
    const previous = deck.captureSnapshot();
    device.sendReport.mockClear();
    const replacement: S15DeckSnapshot = {
      brightness: 30,
      images: [{ wireKey: 2, jpeg: makeJpeg(8, 0x22) }],
    };
    const failure = new Error('restore failed');
    let callIndex = 0;
    device.sendReport.mockImplementation(() => {
      const current = callIndex;
      callIndex += 1;
      return current === 4 ? Promise.reject(failure) : Promise.resolve();
    });

    await expect(deck.restoreSnapshot(replacement)).rejects.toMatchObject({
      code: 'TRANSPORT_ERROR',
      operation: 'restoreSnapshot',
      reportIndex: 4,
      reportCount: 7,
      cause: failure,
    });
    expect(device.sendReport).toHaveBeenCalledTimes(5);
    expect(deck.state).toBe('faulted');
    expect(deck.captureSnapshot()).toEqual(previous);
    expect(backgroundErrors).not.toHaveBeenCalled();
    await deck.close();
  });
});

describe('host-driven reconnect restoration', () => {
  it('runs the host snapshot routine after reconnect without deadlocking', async () => {
    const { deck, device: oldDevice, hid } = await openDeck();
    await deck.setBrightness(65);
    await deck.setKeyJpeg(1, makeJpeg(8, 0x11));
    const previous = deck.captureSnapshot();
    const newDevice = createVendorDevice();
    let snapshot: S15DeckSnapshot | undefined;
    const disconnected = vi.fn();
    const reconnected = vi.fn();
    const restored = vi.fn();
    const errors = vi.fn();
    const keyListener = vi.fn();
    const order: string[] = [];
    deck.onKey(keyListener);
    deck.onDisconnect(() => {
      disconnected();
      snapshot = deck.captureSnapshot();
    });
    deck.onReconnect(() => {
      order.push('reconnect');
      reconnected();
      expect(deck.state).toBe('open');
      expect(deck.opened).toBe(true);
      expect(deck.info.productName).toBe(newDevice.productName);
      expect(newDevice.sendReport).not.toHaveBeenCalled();
      newDevice.emitInput(0, makeInput(13, 1));
      expect(keyListener).toHaveBeenCalledWith({
        wireKey: 13,
        row: 0,
        col: 0,
        state: 1,
        pressed: true,
      });
      void deck.restoreSnapshot(required(snapshot)).then(() => {
        order.push('restored');
        restored();
      }).catch(errors);
      order.push('listener-return');
    });

    oldDevice.setOpened(false);
    hid.emitDisconnect(oldDevice.asHIDDevice());
    expect(disconnected).toHaveBeenCalledTimes(1);
    expect(snapshot).toEqual(previous);

    hid.setDevices([newDevice.asHIDDevice()]);
    hid.emitConnect(newDevice.asHIDDevice());
    await vi.waitFor(() => {
      expect(restored).toHaveBeenCalledTimes(1);
    });

    expect(order).toEqual(['reconnect', 'listener-return', 'restored']);
    expect(reconnected).toHaveBeenCalledTimes(1);
    expect(errors).not.toHaveBeenCalled();
    expect(newDevice.open).toHaveBeenCalledTimes(1);
    expect(oldDevice.sendReport).toHaveBeenCalledTimes(4);
    const reports = sentReports(newDevice);
    expect(reports).toHaveLength(7);
    expect(command(reportData(reports, 0))).toEqual(DIS);
    expect(command(reportData(reports, 6))).toEqual(STP);
    expect(deck.captureSnapshot()).toEqual(previous);
    await deck.close();
    expect(newDevice.close).toHaveBeenCalledTimes(1);
  });

  it('reports reconnect open failure without emitting reconnect', async () => {
    const { deck, device: oldDevice, hid } = await openDeck();
    const reconnected = vi.fn();
    const errors = vi.fn();
    deck.onReconnect(reconnected);
    deck.onError(errors);
    oldDevice.setOpened(false);
    hid.emitDisconnect(oldDevice.asHIDDevice());

    const failure = new Error('open denied');
    const newDevice = createVendorDevice();
    newDevice.open.mockRejectedValue(failure);
    hid.setDevices([newDevice.asHIDDevice()]);
    hid.emitConnect(newDevice.asHIDDevice());
    await vi.waitFor(() => {
      expect(errors).toHaveBeenCalledTimes(1);
    });

    expect(deck.state).toBe('disconnected');
    expect(reconnected).not.toHaveBeenCalled();
    expect(errors.mock.calls[0]?.[0]).toMatchObject({
      code: 'RECONNECT_FAILED',
      cause: failure,
    });
    expect(newDevice.sendReport).not.toHaveBeenCalled();
    await deck.close();
  });
});
