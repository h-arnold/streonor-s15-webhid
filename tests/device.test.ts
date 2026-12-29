import { afterEach, describe, expect, it, vi } from 'vitest';
import { StreonorS15 } from '../src/device.js';
import {
  PRODUCT_ID,
  S15_DEVICE_FILTER,
  VENDOR_ID,
} from '../src/model.js';
import {
  FakeHID,
  bufferBytes,
  createDeferred,
  createKeyboardDevice,
  createVendorDevice,
  flushPromises,
  required,
} from './fake-hid.js';
import type { FakeHIDDevice } from './fake-hid.js';

const ACK = [0x41, 0x43, 0x4B, 0x00, 0x00, 0x4F, 0x4B, 0x00, 0x00];

function makeJpeg(length: number): Uint8Array {
  const jpeg = new Uint8Array(length);
  jpeg.fill(0x5A);
  jpeg[0] = 0xFF;
  jpeg[1] = 0xD8;
  jpeg[length - 2] = 0xFF;
  jpeg[length - 1] = 0xD9;
  return jpeg;
}

function makeInput(wireKey: number, state: number, length = 512): DataView {
  const bytes = new Uint8Array(length);
  bytes.set(ACK, 0);
  if (length > 9) {
    bytes[9] = wireKey;
  }
  if (length > 10) {
    bytes[10] = state;
  }
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function sentReports(device: FakeHIDDevice) {
  return device.sendReport.mock.calls.map(([reportId, data]) => ({
    reportId,
    data: bufferBytes(data),
  }));
}

async function openDeck() {
  const device = createVendorDevice();
  const hid = new FakeHID([device.asHIDDevice()]);
  const deck = await StreonorS15.open(device.asHIDDevice(), hid.asHID());
  return { deck, device, hid };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('discovery and lifecycle', () => {
  it('requests with all four filters, opens only the vendor interface, and sends no init command', async () => {
    const keyboard = createKeyboardDevice();
    const vendor = createVendorDevice();
    const hid = new FakeHID([keyboard.asHIDDevice(), vendor.asHIDDevice()]);
    const deck = await StreonorS15.request(hid.asHID());

    expect(hid.requestDevice).toHaveBeenCalledWith({ filters: [{ ...S15_DEVICE_FILTER }] });
    expect(S15_DEVICE_FILTER).toEqual({
      vendorId: VENDOR_ID,
      productId: PRODUCT_ID,
      usagePage: 0xFF_A0,
      usage: 1,
    });
    expect(keyboard.open).not.toHaveBeenCalled();
    expect(vendor.open).toHaveBeenCalledTimes(1);
    expect(vendor.sendReport).not.toHaveBeenCalled();
    expect(deck.opened).toBe(true);
    await deck.close();
  });

  it('restores saved permission and returns undefined when no deck is saved', async () => {
    const empty = new FakeHID();
    expect(await StreonorS15.restore(empty.asHID())).toBeUndefined();

    const keyboard = createKeyboardDevice();
    const vendor = createVendorDevice();
    const hid = new FakeHID([keyboard.asHIDDevice(), vendor.asHIDDevice()]);
    const deck = await StreonorS15.restore(hid.asHID());
    expect(deck).toBeInstanceOf(StreonorS15);
    expect(vendor.open).toHaveBeenCalledTimes(1);
    expect(keyboard.open).not.toHaveBeenCalled();
    await deck?.close();
  });

  it('lists multiple decks for explicit selection and rejects an ambiguous implicit choice', async () => {
    const first = createVendorDevice('Deck A');
    const second = createVendorDevice('Deck B');
    const hid = new FakeHID([first.asHIDDevice(), second.asHIDDevice()]);
    const candidates = await StreonorS15.list(hid.asHID());
    expect(candidates).toHaveLength(2);
    await expect(StreonorS15.request(hid.asHID())).rejects.toMatchObject({
      code: 'AMBIGUOUS_DEVICE',
    });

    const deck = await StreonorS15.open(required(candidates[1]).device, hid.asHID());
    expect(deck.info.productName).toBe('Deck B');
    expect(first.open).not.toHaveBeenCalled();
    expect(second.open).toHaveBeenCalledTimes(1);
    await deck.close();
  });

  it('wraps open failures and preserves their cause', async () => {
    const device = createVendorDevice();
    const failure = new Error('open denied');
    device.open.mockRejectedValue(failure);
    const hid = new FakeHID([device.asHIDDevice()]);
    await expect(StreonorS15.open(device.asHIDDevice(), hid.asHID())).rejects.toMatchObject({
      code: 'OPEN_FAILED',
      cause: failure,
    });
  });

  it('rejects an empty usable chooser result without opening another interface', async () => {
    const keyboard = createKeyboardDevice();
    const hid = new FakeHID([keyboard.asHIDDevice()]);

    await expect(StreonorS15.request(hid.asHID())).rejects.toMatchObject({
      code: 'DEVICE_NOT_FOUND',
    });
    expect(keyboard.open).not.toHaveBeenCalled();
  });

  it('does not reopen an already-open explicit device', async () => {
    const device = createVendorDevice();
    await device.open();
    const hid = new FakeHID([device.asHIDDevice()]);

    const deck = await StreonorS15.open(device.asHIDDevice(), hid.asHID());

    expect(device.open).toHaveBeenCalledTimes(1);
    expect(deck.opened).toBe(true);
    await deck.close();
  });

  it('wraps close failures and still marks the session closed', async () => {
    const { deck, device } = await openDeck();
    const failure = new Error('close failed');
    device.close.mockRejectedValue(failure);

    await expect(deck.close()).rejects.toMatchObject({
      code: 'CLOSE_FAILED',
      cause: failure,
    });
    expect(deck.state).toBe('closed');
  });

  it('emits only valid full-size input reports and supports unsubscribing', async () => {
    const { deck, device } = await openDeck();
    const listener = vi.fn();
    const unsubscribe = deck.onKey(listener);

    device.emitInput(0, makeInput(13, 1));
    device.emitInput(0, makeInput(13, 0));
    device.emitInput(0, makeInput(13, 1, 11));
    device.emitInput(1, makeInput(13, 1));
    device.emitInput(0, makeInput(16, 1));
    device.emitInput(0, makeInput(13, 2));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenNthCalledWith(1, {
      wireKey: 13,
      row: 0,
      col: 0,
      state: 1,
      pressed: true,
    });
    expect(listener).toHaveBeenNthCalledWith(2, {
      wireKey: 13,
      row: 0,
      col: 0,
      state: 0,
      pressed: false,
    });

    unsubscribe();
    device.emitInput(0, makeInput(1, 1));
    expect(listener).toHaveBeenCalledTimes(2);
    await deck.close();
  });

  it('closes idempotently, removes listeners, and rejects later commands', async () => {
    const { deck, device, hid } = await openDeck();
    const keyListener = vi.fn();
    const disconnectListener = vi.fn();
    deck.onKey(keyListener);
    deck.onDisconnect(disconnectListener);

    const firstClose = deck.close();
    expect(deck.close()).toBe(firstClose);
    await firstClose;
    expect(deck.state).toBe('closed');
    expect(device.close).toHaveBeenCalledTimes(1);
    device.emitInput(0, makeInput(1, 1));
    hid.emitDisconnect(device.asHIDDevice());
    expect(keyListener).not.toHaveBeenCalled();
    expect(disconnectListener).not.toHaveBeenCalled();
    await expect(deck.wake()).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });

  it('reopens the same object after disconnect and emits reconnect', async () => {
    const { deck, device, hid } = await openDeck();
    const disconnected = vi.fn();
    const reconnected = vi.fn();
    deck.onDisconnect(disconnected);
    deck.onReconnect(reconnected);

    device.setOpened(false);
    hid.emitDisconnect(device.asHIDDevice());
    expect(deck.state).toBe('disconnected');
    expect(disconnected).toHaveBeenCalledTimes(1);
    await expect(deck.wake()).rejects.toMatchObject({ code: 'INVALID_STATE' });

    hid.emitConnect(device.asHIDDevice());
    await vi.waitFor(() => { expect(deck.state).toBe('open'); });
    expect(device.open).toHaveBeenCalledTimes(2);
    expect(reconnected).toHaveBeenCalledTimes(1);
    await deck.wake();
    expect(device.sendReport).toHaveBeenCalledTimes(1);
    await deck.close();
  });

  it('adopts an unambiguous new HIDDevice object after reconnect', async () => {
    const { deck, device: oldDevice, hid } = await openDeck();
    const keyListener = vi.fn();
    deck.onKey(keyListener);
    oldDevice.setOpened(false);
    hid.emitDisconnect(oldDevice.asHIDDevice());

    const newDevice = createVendorDevice();
    hid.setDevices([oldDevice.asHIDDevice(), newDevice.asHIDDevice()]);
    hid.emitConnect(newDevice.asHIDDevice());
    await vi.waitFor(() => { expect(deck.state).toBe('open'); });
    expect(newDevice.open).toHaveBeenCalledTimes(1);

    oldDevice.emitInput(0, makeInput(1, 1));
    expect(keyListener).not.toHaveBeenCalled();
    newDevice.emitInput(0, makeInput(1, 1));
    expect(keyListener).toHaveBeenCalledTimes(1);
    await deck.close();
    expect(newDevice.close).toHaveBeenCalledTimes(1);
  });

  it('rejects an ambiguous new-object reconnect without opening it', async () => {
    const { deck, device: oldDevice, hid } = await openDeck();
    const errorListener = vi.fn();
    deck.onError(errorListener);
    oldDevice.setOpened(false);
    hid.emitDisconnect(oldDevice.asHIDDevice());

    const first = createVendorDevice();
    const second = createVendorDevice();
    hid.setDevices([oldDevice.asHIDDevice(), first.asHIDDevice(), second.asHIDDevice()]);
    hid.emitConnect(first.asHIDDevice());
    await vi.waitFor(() => { expect(errorListener).toHaveBeenCalledTimes(1); });
    expect(deck.state).toBe('disconnected');
    expect(first.open).not.toHaveBeenCalled();
    expect(errorListener.mock.calls[0]?.[0]).toMatchObject({ code: 'RECONNECT_FAILED' });
    await deck.close();
  });

  it('unsubscribes lifecycle listeners and retries after a reconnect failure', async () => {
    const { deck, device: oldDevice, hid } = await openDeck();
    const disconnected = vi.fn();
    const reconnected = vi.fn();
    const errors = vi.fn();
    const removedDisconnect = vi.fn();
    const removedReconnect = vi.fn();
    const removedError = vi.fn();
    deck.onDisconnect(disconnected);
    deck.onReconnect(reconnected);
    deck.onError(errors);
    const unsubscribeDisconnect = deck.onDisconnect(removedDisconnect);
    const unsubscribeReconnect = deck.onReconnect(removedReconnect);
    const unsubscribeError = deck.onError(removedError);
    unsubscribeDisconnect();
    unsubscribeReconnect();
    unsubscribeError();

    oldDevice.setOpened(false);
    hid.emitDisconnect(oldDevice.asHIDDevice());
    expect(disconnected).toHaveBeenCalledTimes(1);
    expect(removedDisconnect).not.toHaveBeenCalled();

    const failing = createVendorDevice();
    failing.open.mockRejectedValue(new Error('first open failed'));
    hid.setDevices([failing.asHIDDevice()]);
    hid.emitConnect(failing.asHIDDevice());
    await vi.waitFor(() => {
      expect(errors).toHaveBeenCalledTimes(1);
    });
    expect(reconnected).not.toHaveBeenCalled();
    expect(removedError).not.toHaveBeenCalled();

    const retry = createVendorDevice();
    hid.setDevices([retry.asHIDDevice()]);
    hid.emitConnect(retry.asHIDDevice());
    await vi.waitFor(() => {
      expect(reconnected).toHaveBeenCalledTimes(1);
    });
    expect(removedReconnect).not.toHaveBeenCalled();
    expect(retry.open).toHaveBeenCalledTimes(1);
    expect(deck.state).toBe('open');
    await deck.close();
  });

  it('invalidates a pending transaction when close begins', async () => {
    const { deck, device } = await openDeck();
    const gate = createDeferred();
    device.sendReport.mockImplementationOnce(() => gate.promise);
    const imagePromise = deck.setKeyJpeg(1, makeJpeg(2048));
    await flushPromises();
    expect(device.sendReport).toHaveBeenCalledTimes(1);

    const closePromise = deck.close();
    const imageRejection = expect(imagePromise).rejects.toMatchObject({ code: 'INVALID_STATE' });
    gate.resolve();
    await imageRejection;
    await closePromise;
    expect(device.sendReport).toHaveBeenCalledTimes(1);
    expect(deck.state).toBe('closed');
  });

  it('does not continue an old transaction after disconnect and reconnect', async () => {
    const { deck, device, hid } = await openDeck();
    const gate = createDeferred();
    device.sendReport.mockImplementationOnce(() => gate.promise);
    const imagePromise = deck.setKeyJpeg(1, makeJpeg(2048));
    await flushPromises();

    device.setOpened(false);
    hid.emitDisconnect(device.asHIDDevice());
    const imageRejection = expect(imagePromise).rejects.toMatchObject({ code: 'INVALID_STATE' });
    gate.resolve();
    await imageRejection;
    expect(device.sendReport).toHaveBeenCalledTimes(1);

    hid.emitConnect(device.asHIDDevice());
    await vi.waitFor(() => { expect(deck.state).toBe('open'); });
    await deck.wake();
    expect(device.sendReport).toHaveBeenCalledTimes(2);
    expect([...bufferBytes(device.sendReport.mock.calls[1]?.[1] ?? new Uint8Array()).subarray(0, 3)]).toEqual([
      0x43,
      0x52,
      0x54,
    ]);
    await deck.close();
  });
});

describe('commands and transaction queue', () => {
  it('sends every command as report ID zero with an unprefixed 1024-byte payload', async () => {
    const { deck, device } = await openDeck();
    await deck.wake();
    await deck.setBrightness(80);
    await deck.clearKey(13);
    await deck.refresh();
    await deck.keepAlive();
    await deck.clearAll();

    const reports = sentReports(device);
    expect(reports).toHaveLength(7);
    for (const { reportId, data } of reports) {
      expect(reportId).toBe(0);
      expect(data).toHaveLength(1024);
      expect(data[0]).toBe(0x43);
    }
    expect([...required(reports[5]).data.subarray(0, 12)]).toEqual([
      0x43, 0x52, 0x54, 0, 0, 0x43, 0x4C, 0x45, 0, 0, 0, 0xFF,
    ]);
    expect([...required(reports[6]).data.subarray(5, 8)]).toEqual([0x53, 0x54, 0x50]);
    await deck.close();
  });

  it('regression: individual CLE reports never become full-panel CLE 0xFF + STP', async () => {
    const { deck, device } = await openDeck();
    await deck.clearKey(5);
    await deck.clearKey(6);
    await deck.clearAll();

    const reports = sentReports(device);
    expect(reports).toHaveLength(4);
    for (const { reportId, data } of reports) {
      expect(reportId).toBe(0);
      expect(data).toHaveLength(1024);
    }
    for (const [index, wireKey] of [5, 6].entries()) {
      expect([...required(reports[index]).data.subarray(0, 12)]).toEqual([
        0x43, 0x52, 0x54, 0, 0, 0x43, 0x4C, 0x45, 0, 0, 0, wireKey,
      ]);
    }
    expect([...required(reports[2]).data.subarray(0, 12)]).toEqual([
      0x43, 0x52, 0x54, 0, 0, 0x43, 0x4C, 0x45, 0, 0, 0, 0xFF,
    ]);
    expect([...required(reports[3]).data.subarray(0, 8)]).toEqual([
      0x43, 0x52, 0x54, 0, 0, 0x53, 0x54, 0x50,
    ]);
    await deck.close();
  });

  it('does not interleave brightness inside BAT chunks and STP', async () => {
    const { deck, device } = await openDeck();
    const gate = createDeferred();
    device.sendReport.mockImplementationOnce(() => gate.promise);
    const imagePromise = deck.setKeyJpeg(4, makeJpeg(2050));
    await flushPromises();
    const brightnessPromise = deck.setBrightness(80);
    await flushPromises();
    expect(device.sendReport).toHaveBeenCalledTimes(1);

    gate.resolve();
    await imagePromise;
    await brightnessPromise;
    const reports = sentReports(device);
    expect(reports).toHaveLength(6);
    expect([...required(reports[4]).data.subarray(5, 8)]).toEqual([0x53, 0x54, 0x50]);
    expect([...required(reports[5]).data.subarray(5, 11)]).toEqual([0x4C, 0x49, 0x47, 0, 0, 80]);
    await deck.close();
  });

  it('keeps a multi-image batch and a following clear-all in separate queue entries', async () => {
    const { deck, device } = await openDeck();
    const batchPromise = deck.setKeyJpgs([
      { wireKey: 1, jpeg: makeJpeg(8) },
      { wireKey: 16, jpeg: makeJpeg(9) },
    ]);
    const clearPromise = deck.clearAll();
    await batchPromise;
    await clearPromise;

    const reports = sentReports(device);
    expect(reports).toHaveLength(7);
    expect(required(reports[0]).data[12]).toBe(1);
    expect(required(reports[2]).data[12]).toBe(16);
    expect([...required(reports[4]).data.subarray(5, 8)]).toEqual([0x53, 0x54, 0x50]);
    expect(required(reports[5]).data[11]).toBe(0xFF);
    expect([...required(reports[6]).data.subarray(5, 8)]).toEqual([0x53, 0x54, 0x50]);
    await deck.close();
  });

  it('preflights every raw image before the first write', async () => {
    const { deck, device } = await openDeck();
    await expect(
      deck.setKeyJpgs([
        { wireKey: 1, jpeg: makeJpeg(8) },
        { wireKey: 99, jpeg: makeJpeg(8) },
      ]),
    ).rejects.toThrow(RangeError);
    expect(device.sendReport).not.toHaveBeenCalled();
    expect(deck.state).toBe('open');
    await deck.close();
  });

  it('snapshots caller JPEG bytes while an earlier operation is blocked', async () => {
    const { deck, device } = await openDeck();
    const gate = createDeferred();
    device.sendReport.mockImplementationOnce(() => gate.promise);
    const wakePromise = deck.wake();
    await flushPromises();

    const jpeg = makeJpeg(8);
    const expected = jpeg.slice();
    const imagePromise = deck.setKeyJpeg(1, jpeg);
    jpeg.fill(0);
    gate.resolve();
    await wakePromise;
    await imagePromise;

    const reports = sentReports(device);
    expect(reports).toHaveLength(4);
    expect(required(reports[2]).data.subarray(0, 8)).toEqual(expected);
    await deck.close();
  });

  it.each([0, 1, 4])(
    'faults the session and aborts queued work after output report %i fails',
    async (failureIndex) => {
      const { deck, device } = await openDeck();
      const failure = new Error(`failure ${String(failureIndex)}`);
      let callIndex = 0;
      device.sendReport.mockImplementation(() => {
        const current = callIndex;
        callIndex += 1;
        return current === failureIndex ? Promise.reject(failure) : Promise.resolve();
      });

      const imagePromise = deck.setKeyJpeg(1, makeJpeg(2050));
      const wakePromise = deck.wake();
      const imageRejection = expect(imagePromise).rejects.toMatchObject({
        code: 'TRANSPORT_ERROR',
        operation: 'setKeyJpeg',
        reportIndex: failureIndex,
        reportCount: 5,
        cause: failure,
      });
      const wakeRejection = expect(wakePromise).rejects.toMatchObject({ code: 'INVALID_STATE' });
      await imageRejection;
      await wakeRejection;

      expect(deck.state).toBe('faulted');
      expect(device.sendReport).toHaveBeenCalledTimes(failureIndex + 1);
      await expect(deck.refresh()).rejects.toMatchObject({ code: 'INVALID_STATE' });
      await deck.close();
    },
  );

  it('keeps the session usable after argument validation errors', async () => {
    const { deck, device } = await openDeck();
    await expect(deck.setBrightness(101)).rejects.toThrow(RangeError);
    await expect(deck.setKeyJpeg(1, Uint8Array.from([1, 2, 3, 4]))).rejects.toThrow(TypeError);
    expect(deck.state).toBe('open');
    await deck.wake();
    expect(device.sendReport).toHaveBeenCalledTimes(1);
    await deck.close();
  });
});

describe('optional keep-alive', () => {
  it('sends CONNECT on the shared queue and cleans up its timer', async () => {
    vi.useFakeTimers();
    const { deck, device } = await openDeck();
    deck.startKeepAlive(1000);
    deck.startKeepAlive(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(device.sendReport).toHaveBeenCalledTimes(1);
    expect([...required(sentReports(device)[0]).data.subarray(5, 12)]).toEqual([
      0x43, 0x4F, 0x4E, 0x4E, 0x45, 0x43, 0x54,
    ]);

    deck.stopKeepAlive();
    await vi.advanceTimersByTimeAsync(2000);
    expect(device.sendReport).toHaveBeenCalledTimes(1);
    deck.startKeepAlive(1000);
    await deck.close();
    await vi.advanceTimersByTimeAsync(2000);
    expect(device.sendReport).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid keep-alive intervals without starting a timer', async () => {
    const { deck, device } = await openDeck();

    for (const interval of [0, -1, NaN, Infinity]) {
      expect(() => {
        deck.startKeepAlive(interval);
      }).toThrow(RangeError);
    }
    expect(device.sendReport).not.toHaveBeenCalled();
    expect(deck.state).toBe('open');
    await deck.close();
  });

  it('reports a background write failure once and stops the timer', async () => {
    vi.useFakeTimers();
    const { deck, device } = await openDeck();
    const failure = new Error('keep-alive failed');
    const errorListener = vi.fn();
    deck.onError(errorListener);
    device.sendReport.mockRejectedValue(failure);
    deck.startKeepAlive(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => { expect(errorListener).toHaveBeenCalledTimes(1); });
    expect(deck.state).toBe('faulted');
    await vi.advanceTimersByTimeAsync(3000);
    expect(device.sendReport).toHaveBeenCalledTimes(1);
    await deck.close();
  });
});
