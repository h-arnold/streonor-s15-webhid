import {
  KEY_LAYOUT,
  S15Error,
  S15TransportError,
  STRIP_KEYS,
  StreonorS15,
  imageSizeForKey,
  positionForKey,
} from '../src/index.js';
import type { S15DeckSnapshot, S15KeyEvent } from '../src/index.js';

function makeTile(wireKey: number, width = imageSizeForKey(wireKey), height = width): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (context === null) {
    throw new Error('Could not acquire the demo canvas context.');
  }

  const quadrants = [
    { x: 0, y: 0, color: '#d62728' },
    { x: width / 2, y: 0, color: '#2ca02c' },
    { x: 0, y: height / 2, color: '#1f77b4' },
    { x: width / 2, y: height / 2, color: '#ffdf00' },
  ];
  for (const quadrant of quadrants) {
    context.fillStyle = quadrant.color;
    context.fillRect(quadrant.x, quadrant.y, width / 2, height / 2);
  }

  context.fillStyle = 'rgba(0, 0, 0, 0.76)';
  context.fillRect(width * 0.15, height * 0.25, width * 0.7, height * 0.5);
  context.fillStyle = '#ffffff';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const fontSize = Math.max(12, Math.floor(Math.min(width, height) * 0.25));
  context.font = `bold ${String(fontSize)}px monospace`;
  context.fillText(String(wireKey), width / 2, height * 0.46);
  const position = positionForKey(wireKey);
  const smallFont = Math.max(9, Math.floor(fontSize * 0.42));
  context.font = `${String(smallFont)}px monospace`;
  context.fillText(
    `r${String(position.row)} c${String(position.col)}`,
    width / 2,
    height * 0.65,
  );
  context.fillStyle = 'rgba(0, 0, 0, 0.88)';
  context.fillRect(0, 0, width, height * 0.14);
  context.fillStyle = '#ffffff';
  context.font = `bold ${String(smallFont)}px monospace`;
  context.fillText('TOP', width / 2, height * 0.07);
  return canvas;
}


async function canvasJpeg(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result === null) {
        reject(new Error('Canvas returned a null JPEG blob.'));
      } else {
        resolve(result);
      }
    }, 'image/jpeg', 0.92);
  });
  return new Uint8Array(await blob.arrayBuffer());
}


function reportBytes(report: HIDReportInfo): number {
  let bits = 0;
  const items = report.items ?? [];
  for (const item of items) {
    bits += (item.reportSize ?? 0) * (item.reportCount ?? 0);
  }
  return bits / 8;
}


function describeReport(report: HIDReportInfo): Record<string, unknown> {
  return {
    reportId: report.reportId,
    byteLength: reportBytes(report),
    items: report.items,
  };
}


function describeCollection(collection: HIDCollectionInfo): Record<string, unknown> {
  return {
    usagePage: collection.usagePage,
    usage: collection.usage,
    type: collection.type,
    inputReports: collection.inputReports?.map((report) => describeReport(report)),
    outputReports: collection.outputReports?.map((report) => describeReport(report)),
    featureReports: collection.featureReports?.map((report) => describeReport(report)),
    children: collection.children?.map((collection) => describeCollection(collection)),
  };
}


function describeDevice(device: HIDDevice): Record<string, unknown> {
  return {
    productName: device.productName,
    vendorId: `0x${device.vendorId.toString(16)}`,
    productId: `0x${device.productId.toString(16)}`,
    opened: device.opened,
    collections: device.collections.map((collection) => describeCollection(collection)),
  };
}


function runDemo(): void {
  function byId<T extends HTMLElement>(id: string, type: new () => T): T {
    const element = document.querySelector(`#${id}`);
    if (!(element instanceof type)) {
      throw new TypeError(`Missing or invalid #${id}.`);
    }
    return element;
  }

  const statusElement = byId('status', HTMLElement);
  const interfaceElement = byId('interface', HTMLPreElement);
  const logElement = byId('log', HTMLPreElement);
  const keyGrid = byId('key-grid', HTMLDivElement);
  const keyEventElement = byId('key-event', HTMLParagraphElement);
  const keyCoverageElement = byId('key-coverage', HTMLParagraphElement);
  const brightnessInput = byId('brightness', HTMLInputElement);
  const brightnessOutput = byId('brightness-value', HTMLOutputElement);
  const wireKeyInput = byId('wire-key', HTMLInputElement);
  const fileInput = byId('image-file', HTMLInputElement);
  const connectButton = byId('connect', HTMLButtonElement);
  const restoreButton = byId('restore', HTMLButtonElement);
  const closeButton = byId('close', HTMLButtonElement);
  const browserHID = (navigator as Partial<Navigator>).hid;
  const hasWebHID = browserHID !== undefined;

  let deck: StreonorS15 | undefined;
  const seenPressed = new Set<number>();
  const seenReleased = new Set<number>();

  function getHID(): HID {
    if (browserHID === undefined) {
      throw new Error('WebHID is unavailable in this browser.');
    }
    return browserHID;
  }

  function requireDeck(): StreonorS15 {
    if (deck === undefined) {
      throw new Error('Connect a deck first.');
    }
    return deck;
  }

  function formatError(error: unknown): string {
    let message: string;
    if (error instanceof S15TransportError) {
      message = `${error.name} [${error.code}] ${error.message} (report index ${String(error.reportIndex)})`;
    } else if (error instanceof S15Error) {
      message = `${error.name} [${error.code}] ${error.message}`;
    } else if (error instanceof Error) {
      message = `${error.name}: ${error.message}`;
    } else {
      message = String(error);
    }
    if (error instanceof Error && error.cause !== undefined) {
      message += ` | cause: ${formatError(error.cause)}`;
    }
    return message;
  }

  function log(message: string): void {
    logElement.textContent += `${new Date().toISOString()} ${message}\n`;
    logElement.scrollTop = logElement.scrollHeight;
  }

  function updateStatus(): void {
    statusElement.textContent =
      deck === undefined ? 'Not connected' : `${deck.state} (${deck.info.productName})`;
    const isOpen = deck?.state === 'open';
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-connected]')) {
      button.disabled = !isOpen;
    }
    connectButton.disabled = deck !== undefined || !hasWebHID;
    restoreButton.disabled = deck !== undefined || !hasWebHID;
    closeButton.disabled =
      deck === undefined || deck.state === 'closing' || deck.state === 'closed';
  }

  async function perform(label: string, operation: () => void | Promise<void>): Promise<void> {
    log(`${label}: started`);
    try {
      await operation();
      log(`${label}: OK`);
    } catch (error) {
      log(`${label}: ERROR ${formatError(error)}`);
    } finally {
      updateStatus();
    }
  }

  function onClick(id: string, listener: () => void): void {
    byId(id, HTMLButtonElement).addEventListener('click', listener);
  }

  function commandButton(
    id: string,
    label: string,
    operation: (deck: StreonorS15) => void | Promise<void>,
  ): void {
    onClick(id, () => {
      void perform(label, () => operation(requireDeck()));
    });
  }

  function selectedKey(): number {
    return Number(wireKeyInput.value);
  }

  async function refreshInterfaceLog(): Promise<void> {
    try {
      const devices = await getHID().getDevices();
      interfaceElement.textContent = JSON.stringify(devices.map((device) => describeDevice(device)), undefined, 2);
      log(`Enumerated ${String(devices.length)} granted HID interface(s).`);
    } catch (error) {
      log(`Interface enumeration: ERROR ${formatError(error)}`);
    }
  }

  function updateCoverage(): void {
    keyCoverageElement.textContent = `Pressed: ${[...seenPressed].join(', ') || 'none'} | Released: ${[...seenReleased].join(', ') || 'none'}`;
  }

  function handleKey(event: S15KeyEvent): void {
    const state = event.pressed ? 'pressed' : 'released';
    const message = `Key ${String(event.wireKey)} row ${String(event.row)} col ${String(event.col)} ${state}`;
    keyEventElement.textContent = message;
    log(message);
    if (event.pressed) {
      seenPressed.add(event.wireKey);
    } else {
      seenReleased.add(event.wireKey);
    }
    updateCoverage();
  }

  function setDeck(next: StreonorS15): void {
    deck = next;
    let disconnectedSnapshot: S15DeckSnapshot | undefined;
    next.onKey(handleKey);
    next.onDisconnect(() => {
      disconnectedSnapshot = next.captureSnapshot();
      log(
        `Device disconnected; captured ${String(disconnectedSnapshot.images.length)} image(s); waiting for reconnect.`,
      );
      updateStatus();
    });
    next.onReconnect(() => {
      const snapshot = disconnectedSnapshot ?? next.captureSnapshot();
      disconnectedSnapshot = undefined;
      log(`Device reconnected and reopened; restoring ${String(snapshot.images.length)} image(s).`);
      updateStatus();
      void perform('Reconnect initialize + restore', () =>
        next.restoreSnapshot(snapshot, Number(brightnessInput.value)),
      );
      void refreshInterfaceLog();
    });
    next.onError((error) => {
      log(`Background error: ${formatError(error)}`);
      updateStatus();
    });
    log(`Opened ${next.info.productName}; no initialization command sent.`);
    updateStatus();
    void refreshInterfaceLog();
  }

  async function finishConnect(request: Promise<StreonorS15>): Promise<void> {
    try {
      setDeck(await request);
    } catch (error) {
      log(`Connect: ERROR ${formatError(error)}`);
      updateStatus();
    }
  }

  function addKeyButton(wireKey: number, label: string): void {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.dataset['connected'] = '';
    button.disabled = true;
    button.addEventListener('click', () => {
      void perform(`Upload key ${String(wireKey)} canvas`, () =>
        requireDeck().setKeyImage(wireKey, makeTile(wireKey)),
      );
    });
    keyGrid.append(button);
  }

  function generateKeyGrid(): void {
    for (const [row, columns] of KEY_LAYOUT.entries()) {
      for (const [col, wireKey] of columns.entries()) {
        addKeyButton(wireKey, `r${String(row)} c${String(col)}\nkey ${String(wireKey)}`);
      }
      const stripKey = STRIP_KEYS[row];
      if (stripKey === undefined) {
        throw new Error(`Missing strip key for row ${String(row)}.`);
      }
      addKeyButton(stripKey, `strip r${String(row)}\nkey ${String(stripKey)}`);
    }
  }

  onClick('connect', () => {
    try {
      // Keep requestDevice() directly in the click task for user activation.
      const request = StreonorS15.request(getHID());
      void finishConnect(request);
    } catch (error) {
      log(`Connect: ERROR ${formatError(error)}`);
    }
  });

  onClick('restore', () => {
    void perform('Restore', async () => {
      const restored = await StreonorS15.restore(getHID());
      if (restored === undefined) {
        log('Restore: no saved Streonor S15 vendor interface.');
        return;
      }
      setDeck(restored);
    });
  });

  onClick('close', () => {
    const current = deck;
    if (current === undefined) {
      return;
    }
    void perform('Close', async () => {
      await current.close();
      if (deck === current) {
        deck = undefined;
      }
    });
  });

  onClick('log-interfaces', () => {
    void refreshInterfaceLog();
  });
  onClick('clear-log', () => {
    logElement.textContent = '';
  });

  commandButton('wake', 'Wake', async (current) => current.wake());
  commandButton('set-brightness', 'Set brightness', async (current) =>
    current.setBrightness(Number(brightnessInput.value)),
  );
  commandButton('clear-key', 'Clear key', async (current) => current.clearKey(selectedKey()));
  commandButton('refresh', 'Refresh / STP', async (current) => current.refresh());
  commandButton('clear-all', 'Clear all + STP', async (current) => current.clearAll());
  commandButton('keep-alive', 'Keep alive', async (current) => current.keepAlive());
  commandButton('start-keepalive', 'Start keep-alive', (current) => {
    current.startKeepAlive(10_000);
  });
  commandButton('stop-keepalive', 'Stop keep-alive', (current) => {
    current.stopKeepAlive();
  });

  commandButton('populate-all', 'Populate all 18', async (current) => {
    const keys: readonly number[] = [...KEY_LAYOUT.flat(), ...STRIP_KEYS];
    await current.setKeyImages(keys.map((wireKey) => ({ wireKey, source: makeTile(wireKey) })));
  });
  commandButton('orientation-canvas', 'Canvas orientation', async (current) => {
    const wireKey = selectedKey();
    await current.setKeyImage(wireKey, makeTile(wireKey, 140, 90));
  });
  commandButton('raw-jpeg', 'Raw JPEG', async (current) => {
    const wireKey = selectedKey();
    const jpeg = await canvasJpeg(makeTile(wireKey));
    await current.setKeyJpeg(wireKey, jpeg);
    log('Raw JPEG committed without a driver transform; expect deck-native rotation.');
  });
  commandButton('image-element', 'HTMLImageElement image', async (current) => {
    const wireKey = selectedKey();
    const image = document.createElement('img');
    image.src = makeTile(wireKey).toDataURL('image/jpeg', 0.92);
    await image.decode();
    await current.setKeyImage(wireKey, image);
  });
  commandButton('image-bitmap', 'ImageBitmap image', async (current) => {
    const wireKey = selectedKey();
    const bitmap = await createImageBitmap(makeTile(wireKey));
    try {
      await current.setKeyImage(wireKey, bitmap);
    } finally {
      bitmap.close();
    }
  });
  commandButton('upload-blob', 'Blob image', async (current) => {
    const file = fileInput.files?.[0];
    if (file === undefined) {
      throw new Error('Choose an image file first.');
    }
    await current.setKeyImage(selectedKey(), file);
  });
  commandButton('invalid-jpeg', 'Invalid JPEG (expected error)', async (current) =>
    current.setKeyJpeg(selectedKey(), Uint8Array.from([1, 2, 3, 4])),
  );

  brightnessInput.addEventListener('input', () => {
    brightnessOutput.value = brightnessInput.value;
  });

  generateKeyGrid();
  brightnessOutput.value = brightnessInput.value;
  updateCoverage();
  updateStatus();
  void refreshInterfaceLog();
}

runDemo();
