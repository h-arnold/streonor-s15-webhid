import { S15Error, S15TransportError } from './errors.js';
import { encodeS15Image } from './image.js';
import type { S15ImageOptions, S15ImageSource } from './image.js';
import {
  findS15Devices,
  getS15DeviceInfo,
  resolveHID,
  selectS15Device,
} from './interface.js';
import type { S15DeviceCandidate, S15DeviceInfo } from './interface.js';
import {
  INPUT_REPORT_SIZE,
  PRODUCT_ID,
  S15_DEVICE_FILTER,
  VENDOR_ID,
  imageSizeForKey,
} from './model.js';
import type { S15KeyEvent } from './model.js';
import {
  buildBrightnessReport,
  buildClearReport,
  buildImageBatch,
  buildKeepAliveReport,
  buildRefreshReport,
  buildWakeReport,
  parseKeyReport,
} from './protocol.js';
import type { S15JpegImage } from './protocol.js';

export type S15ConnectionState =
  | 'open'
  | 'disconnected'
  | 'reconnecting'
  | 'faulted'
  | 'closing'
  | 'closed';

export interface S15SourceImage {
  readonly wireKey: number;
  readonly source: S15ImageSource;
}

/**
Last-known output state written through one driver instance, not a hardware framebuffer read.
*/
export interface S15DeckSnapshot {
  readonly brightness: number | undefined;
  readonly images: readonly S15JpegImage[];
}

function copyJpegImages(images: readonly S15JpegImage[]): S15JpegImage[] {
  return images.map(({ wireKey, jpeg }) => ({ wireKey, jpeg: jpeg.slice() }));
}

function buildInitializationReports(
  brightness: number,
  images: readonly S15JpegImage[],
): Uint8Array<ArrayBuffer>[] {
  const reports = [
    buildWakeReport(),
    buildBrightnessReport(brightness),
    buildClearReport(0xFF),
    buildRefreshReport(),
  ];
  if (images.length > 0) {
    reports.push(...buildImageBatch(images));
  }
  return reports;
}

type InputListener = (event: HIDInputReportEvent) => void;

export class StreonorS15 {
  /**
  Call directly from a user gesture. No initialization command is implicit.
  */
  static async request(hid?: HID): Promise<StreonorS15> {
    const resolvedHID = resolveHID(hid);
    const devices = await resolvedHID.requestDevice({ filters: [{ ...S15_DEVICE_FILTER }] });
    const selected = selectS15Device(devices);
    if (selected === undefined) {
      throw new S15Error(
        'DEVICE_NOT_FOUND',
        'The chooser returned no usable Streonor S15 vendor interface.',
      );
    }
    return this.open(selected.device, resolvedHID);
  }

  /**
  Restore saved permission without a chooser; return undefined when no deck is saved.
  */
  static async restore(hid?: HID): Promise<StreonorS15 | undefined> {
    const resolvedHID = resolveHID(hid);
    const selected = selectS15Device(await resolvedHID.getDevices());
    return selected === undefined ? undefined : this.open(selected.device, resolvedHID);
  }

  /**
  List valid saved-permission vendor interfaces so callers can choose between decks.
  */
  static async list(hid?: HID): Promise<readonly S15DeviceCandidate[]> {
    return findS15Devices(await resolveHID(hid).getDevices());
  }

  /**
  Open an explicitly selected interface using the same strict validator as request/restore.
  */
  static async open(device: HIDDevice, hid?: HID): Promise<StreonorS15> {
    const resolvedHID = resolveHID(hid);
    const info = getS15DeviceInfo(device);
    if (!device.opened) {
      try {
        await device.open();
      } catch (error) {
        throw new S15Error('OPEN_FAILED', `Could not open ${info.productName}.`, { cause: error });
      }
    }
    return new StreonorS15(device, resolvedHID, info);
  }

  private device: HIDDevice;
  private readonly hid: HID;
  private currentInfo: S15DeviceInfo;
  private connectionState: S15ConnectionState = 'open';
  private generation = 0;
  private tail: Promise<void> = Promise.resolve();
  private closePromise: Promise<void> | undefined;
  private keepAliveTimer: ReturnType<typeof setInterval> | undefined;
  private inputListener: InputListener | undefined;
  private brightnessPercent: number | undefined;
  private readonly keyJpgs = new Map<number, Uint8Array>();

  private readonly keyListeners = new Set<(event: S15KeyEvent) => void>();
  private readonly disconnectListeners = new Set<() => void>();
  private readonly reconnectListeners = new Set<() => void>();
  private readonly errorListeners = new Set<(error: unknown) => void>();

  private readonly handleDisconnect = (event: HIDConnectionEvent): void => {
    const disconnectedDevice = event.device;
    if (
      disconnectedDevice !== this.device ||
      this.connectionState === 'closing' ||
      this.connectionState === 'closed' ||
      this.connectionState === 'disconnected'
    ) {
      return;
    }
    this.connectionState = 'disconnected';
    this.generation += 1;
    this.stopKeepAlive();
    this.removeInputListener();
    for (const listener of this.disconnectListeners) {
      listener();
    }
  };

  private readonly handleConnect = (event: HIDConnectionEvent): void => {
    const candidate = event.device;
    if (
      this.connectionState !== 'disconnected' ||
      candidate.vendorId !== VENDOR_ID ||
      candidate.productId !== PRODUCT_ID ||
      candidate.productName !== this.currentInfo.productName
    ) {
      return;
    }
    this.connectionState = 'reconnecting';
    const generation = this.generation;
    void this.schedule(() => this.reconnect(candidate, generation));
  };

  private constructor(device: HIDDevice, hid: HID, info: S15DeviceInfo) {
    this.device = device;
    this.hid = hid;
    this.currentInfo = info;
    this.hid.addEventListener('connect', this.handleConnect);
    this.hid.addEventListener('disconnect', this.handleDisconnect);
    this.addInputListener();
  }

  private assertOpen(): void {
    if (this.connectionState !== 'open') {
      throw new S15Error(
        'INVALID_STATE',
        `The Streonor S15 session is ${this.connectionState}, not open.`,
      );
    }
  }

  private assertCurrent(generation: number): void {
    if (generation !== this.generation || this.connectionState !== 'open') {
      throw new S15Error(
        'INVALID_STATE',
        `The operation was interrupted while the session was ${this.connectionState}.`,
      );
    }
  }

  private async runAfterTail<T>(operation: () => Promise<T>): Promise<T> {
    await this.tail;
    const result = await operation();
    return result;
  }

  private async settle(promise: Promise<unknown>): Promise<void> {
    try {
      await promise;
    } catch {
      // The original promise still rejects for its caller; the queue must remain usable.
    }
  }

  private schedule<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.runAfterTail(operation);
    this.tail = this.settle(result);
    return result;
  }

  private enqueue(operation: (generation: number) => Promise<void>): Promise<void> {
    this.assertOpen();
    const generation = this.generation;
    return this.schedule(async () => {
      this.assertCurrent(generation);
      await operation(generation);
    });
  }

  private async sendReports(
    operation: string,
    reports: readonly Uint8Array<ArrayBuffer>[],
    generation: number,
  ): Promise<void> {
    for (const [index, report] of reports.entries()) {
      this.assertCurrent(generation);
      try {
        await this.device.sendReport(0, report);
      } catch (error) {
        if (generation === this.generation && this.connectionState === 'open') {
          this.fault();
        }
        throw new S15TransportError(operation, index, reports.length, error);
      }
      this.assertCurrent(generation);
    }
  }

  /**
  A partial image can leave firmware expecting chunks, so later writes are unsafe.
  */
  private fault(): void {
    this.connectionState = 'faulted';
    this.generation += 1;
    this.stopKeepAlive();
    this.removeInputListener();
  }

  private addInputListener(): void {
    const generation = this.generation;
    const listener: InputListener = (event) => {
      if (
        generation !== this.generation ||
        this.connectionState !== 'open' ||
        event.data.byteLength !== INPUT_REPORT_SIZE
      ) {
        return;
      }
      const keyEvent = parseKeyReport(event.reportId, event.data);
      if (keyEvent !== undefined) {
        for (const keyListener of this.keyListeners) {
          keyListener(keyEvent);
        }
      }
    };
    this.inputListener = listener;
    this.device.addEventListener('inputreport', listener);
  }

  private removeInputListener(): void {
    if (this.inputListener === undefined) {
      return;
    }
    this.device.removeEventListener('inputreport', this.inputListener);
    this.inputListener = undefined;
  }

  private isReconnectCurrent(generation: number): boolean {
    return generation === this.generation && this.connectionState === 'reconnecting';
  }

  private sameIdentity(info: S15DeviceInfo): boolean {
    return (
      info.vendorId === this.currentInfo.vendorId &&
      info.productId === this.currentInfo.productId &&
      info.productName === this.currentInfo.productName
    );
  }

  private async validateReplacement(candidate: HIDDevice): Promise<void> {
    if (candidate === this.device) {
      return;
    }
    const alternatives = findS15Devices(await this.hid.getDevices()).filter(
      (entry) => entry.device !== this.device && this.sameIdentity(entry.info),
    );
    if (alternatives.length !== 1 || alternatives[0]?.device !== candidate) {
      throw new S15Error(
        'AMBIGUOUS_DEVICE',
        'The reconnected interface is a new HIDDevice object and cannot be distinguished safely from other saved decks. Call open(device) explicitly.',
      );
    }
  }

  private async closeStaleReplacement(candidate: HIDDevice): Promise<void> {
    if (candidate === this.device || !candidate.opened) {
      return;
    }
    try {
      await candidate.close();
    } catch {
      // The explicit close operation is already queued behind this reconnect.
    }
  }

  private async reconnect(candidate: HIDDevice, generation: number): Promise<void> {
    try {
      if (!this.isReconnectCurrent(generation)) {
        return;
      }
      const candidateInfo = getS15DeviceInfo(candidate);
      if (!this.sameIdentity(candidateInfo)) {
        return;
      }

      await this.validateReplacement(candidate);
      if (!this.isReconnectCurrent(generation)) {
        return;
      }

      if (!candidate.opened) {
        await candidate.open();
      }
      if (!this.isReconnectCurrent(generation)) {
        await this.closeStaleReplacement(candidate);
        return;
      }

      this.device = candidate;
      this.currentInfo = getS15DeviceInfo(candidate);
      this.addInputListener();
      this.connectionState = 'open';
      for (const listener of this.reconnectListeners) {
        listener();
      }
    } catch (error) {
      if (this.isReconnectCurrent(generation)) {
        this.connectionState = 'disconnected';
        this.notifyError(
          new S15Error('RECONNECT_FAILED', 'Could not reopen the Streonor S15.', { cause: error }),
        );
      }
    }
  }

  private async runKeepAlive(): Promise<void> {
    try {
      await this.keepAlive();
    } catch (error) {
      this.stopKeepAlive();
      if (this.connectionState === 'faulted') {
        this.notifyError(error);
      }
    }
  }

  private notifyError(error: unknown): void {
    for (const listener of this.errorListeners) {
      listener(error);
    }
  }

  private async writeImages(
    operation: string,
    images: readonly S15JpegImage[],
  ): Promise<void> {
    const cachedImages = copyJpegImages(images);
    const reports = buildImageBatch(cachedImages);
    await this.enqueue(async (generation) => {
      await this.sendReports(operation, reports, generation);
      for (const { wireKey, jpeg } of cachedImages) {
        this.keyJpgs.set(wireKey, jpeg);
      }
    });
  }

  get info(): S15DeviceInfo {
    return this.currentInfo;
  }

  get state(): S15ConnectionState {
    return this.connectionState;
  }

  get opened(): boolean {
    return this.connectionState === 'open' && this.device.opened;
  }

  onKey(listener: (event: S15KeyEvent) => void): () => void {
    this.keyListeners.add(listener);
    return () => {
      this.keyListeners.delete(listener);
    };
  }

  /**
  Fired when the current device disconnects. Commands reject until a reconnect completes.
  */
  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => {
      this.disconnectListeners.delete(listener);
    };
  }

  /**
  Fired after reopening, before any caller-initiated restoration has completed.
  Listener return values are ignored; listeners must catch their own async errors.
  */
  onReconnect(listener: () => void): () => void {
    this.reconnectListeners.add(listener);
    return () => {
      this.reconnectListeners.delete(listener);
    };
  }

  /**
  Background keep-alive/reconnect failures. Command failures reject directly.
  */
  onError(listener: (error: unknown) => void): () => void {
    this.errorListeners.add(listener);
    return () => {
      this.errorListeners.delete(listener);
    };
  }

  /**
  Copy the last successfully completed brightness/image state. Cleared keys are absent.
  This is an in-memory snapshot, not a read from the deck; new instances start empty.
  */
  captureSnapshot(): S15DeckSnapshot {
    const images = [...this.keyJpgs].map(([wireKey, jpeg]) => ({ wireKey, jpeg }));
    images.sort((first, second) => first.wireKey - second.wireKey);
    return {
      brightness: this.brightnessPercent,
      images: copyJpegImages(images),
    };
  }

  /**
  Run wake, brightness, clear-all + STP, then restore snapshot images with one final STP.
  The complete routine is one queue entry and rejects if any output report fails.
  */
  async restoreSnapshot(
    snapshot: S15DeckSnapshot,
    fallbackBrightness = 80,
  ): Promise<void> {
    this.assertOpen();
    const brightness = snapshot.brightness ?? fallbackBrightness;
    const images = copyJpegImages(snapshot.images);
    const reports = buildInitializationReports(brightness, images);
    await this.enqueue(async (generation) => {
      await this.sendReports('restoreSnapshot', reports, generation);
      this.brightnessPercent = brightness;
      this.keyJpgs.clear();
      for (const { wireKey, jpeg } of images) {
        this.keyJpgs.set(wireKey, jpeg);
      }
    });
  }

  async wake(): Promise<void> {
    const reports = [buildWakeReport()];
    await this.enqueue((generation) => this.sendReports('wake', reports, generation));
  }

  async setBrightness(percent: number): Promise<void> {
    const reports = [buildBrightnessReport(percent)];
    await this.enqueue(async (generation) => {
      await this.sendReports('setBrightness', reports, generation);
      this.brightnessPercent = percent;
    });
  }

  /**
  Clear one key without an implicit STP; call refresh() when a commit is desired.
  */
  async clearKey(wireKey: number): Promise<void> {
    const reports = [buildClearReport(wireKey)];
    await this.enqueue(async (generation) => {
      await this.sendReports('clearKey', reports, generation);
      if (wireKey === 0xFF) {
        this.keyJpgs.clear();
      } else {
        this.keyJpgs.delete(wireKey);
      }
    });
  }

  /**
  Clear all keys and commit as one atomic queue entry.
  */
  async clearAll(): Promise<void> {
    const reports = [buildClearReport(0xFF), buildRefreshReport()];
    await this.enqueue(async (generation) => {
      await this.sendReports('clearAll', reports, generation);
      this.keyJpgs.clear();
    });
  }

  async refresh(): Promise<void> {
    const reports = [buildRefreshReport()];
    await this.enqueue((generation) => this.sendReports('refresh', reports, generation));
  }

  async keepAlive(): Promise<void> {
    const reports = [buildKeepAliveReport()];
    await this.enqueue((generation) => this.sendReports('keepAlive', reports, generation));
  }

  /**
  Start optional CONNECT writes. Keep-alive is disabled by default.
  */
  startKeepAlive(intervalMs = 10_000): void {
    this.assertOpen();
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new RangeError(
        `Keep-alive interval must be positive; received ${String(intervalMs)}.`,
      );
    }
    if (this.keepAliveTimer !== undefined) {
      return;
    }
    this.keepAliveTimer = setInterval(() => {
      void this.runKeepAlive();
    }, intervalMs);
  }

  stopKeepAlive(): void {
    if (this.keepAliveTimer === undefined) {
      return;
    }
    clearInterval(this.keepAliveTimer);
    this.keepAliveTimer = undefined;
  }

  /**
  Upload an unmodified JPEG as BAT + chunks + STP in one queue entry.
  */
  async setKeyJpeg(wireKey: number, jpeg: Uint8Array): Promise<void> {
    await this.writeImages('setKeyJpeg', [{ wireKey, jpeg }]);
  }

  /**
  Upload several unmodified JPEGs with one final STP and no intervening operations.
  */
  async setKeyJpgs(images: readonly S15JpegImage[]): Promise<void> {
    await this.writeImages('setKeyJpgs', images);
  }

  /**
  Decode, resize, rotate 90° CCW, JPEG-encode, upload, and commit one image.
  */
  async setKeyImage(
    wireKey: number,
    source: S15ImageSource,
    options: S15ImageOptions = {},
  ): Promise<void> {
    this.assertOpen();
    const jpeg = await encodeS15Image(source, imageSizeForKey(wireKey), options);
    await this.setKeyJpeg(wireKey, jpeg);
  }

  /**
  Encode a complete batch before writing, then commit all images with one STP.
  */
  async setKeyImages(
    images: readonly S15SourceImage[],
    options: S15ImageOptions = {},
  ): Promise<void> {
    this.assertOpen();
    const encoded: S15JpegImage[] = [];
    for (const { wireKey, source } of images) {
      encoded.push({
        wireKey,
        jpeg: await encodeS15Image(source, imageSizeForKey(wireKey), options),
      });
    }
    await this.setKeyJpgs(encoded);
  }

  /**
  Stop new work, invalidate queued work, remove listeners, and close the device.
  */
  close(): Promise<void> {
    if (this.closePromise !== undefined) {
      return this.closePromise;
    }
    this.connectionState = 'closing';
    this.generation += 1;
    this.stopKeepAlive();
    this.removeInputListener();
    this.hid.removeEventListener('connect', this.handleConnect);
    this.hid.removeEventListener('disconnect', this.handleDisconnect);

    this.closePromise = this.schedule(async () => {
      try {
        if (this.device.opened) {
          await this.device.close();
        }
      } catch (error) {
        throw new S15Error('CLOSE_FAILED', `Could not close ${this.currentInfo.productName}.`, {
          cause: error,
        });
      } finally {
        this.connectionState = 'closed';
      }
    });
    return this.closePromise;
  }
}
