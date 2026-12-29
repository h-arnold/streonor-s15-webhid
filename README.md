# @h-arnold/streonor-s15-webhid

A framework-independent TypeScript/ESM WebHID driver for the Streonor S15 Max/S15 (USB `1500:3005`). Browser applications bundle the driver; Node.js is used only for development tooling and tests.

The library covers discovery, interface validation, lifecycle notifications, physical key events, images, brightness, clear/commit operations, optional keep-alive, transport failures, and explicit snapshot restoration after reconnect. It deliberately does **not** provide soundboard actions, audio, profiles, key-to-action mapping, tile designs, application state, or UI adapters.

## Requirements

- A desktop browser with WebHID support. Chromium is the validated target; other browsers have not been hardware-validated here.
- A secure context: HTTPS or `localhost`.
- A user gesture for the initial device chooser.
- Exclusive access to the deck. Stop vendor software, native drivers, other browser tabs, and other deck owners before connecting.
- For development: Node.js `26.15.1` and npm `12.2.3` or newer, as pinned by `.nvmrc` and `package.json`, or the provided VS Code devcontainer (`.devcontainer/`), which installs the pinned toolchain, Chromium, and the Playwright MCP server.

If the browser runs in a VM, the USB device must also be forwarded into that VM after every physical replug. A browser cannot reconnect to a device that the VM cannot see. The devcontainer instead bind-mounts the host `/dev/bus/usb` as a live view, so replugs appear in the container automatically; the host udev rule in `.devcontainer/99-streonor-s15.rules` must still be installed (see `.devcontainer/README.md`).

## Install and build

For local development:

```sh
nvm use
npm ci
npm run build
```

The package entry point is `dist/index.js`, with declarations in `dist/index.d.ts`. Only `dist/` is listed for publication.

Package consumers can use:

```ts
import { StreonorS15 } from '@h-arnold/streonor-s15-webhid';
```

Within this repository, browser source can instead import from `./src/index.js`; the bundler resolves the TypeScript source. Direct `dist/` consumers should run `npm run build` first.

## Installing from GitHub Packages

This package is published to GitHub Packages under the `@h-arnold` scope. To install it in your project:

1. Create a GitHub personal access token (classic) with the `read:packages` scope.
2. Add the following to your project's `.npmrc`:

   ```
   @h-arnold:registry=https://npm.pkg.github.com
   //npm.pkg.github.com/:_authToken=YOUR_GITHUB_TOKEN
   ```

3. Install the package:

   ```sh
   npm install @h-arnold/streonor-s15-webhid
   ```

Then import as usual:

```ts
import { StreonorS15 } from '@h-arnold/streonor-s15-webhid';
```

## Devcontainer

A VS Code devcontainer (`.devcontainer/`) is provided for rootless Docker on the host. It runs as root (container root maps to the host user under rootless Docker), installs the pinned Node `26.15.1` / npm `12.2.3` toolchain, Chromium, and the Playwright MCP server, and bind-mounts the host `/dev/bus/usb` so in-container Chromium can reach the deck over WebHID.

One-time host setup: install the udev rule `.devcontainer/99-streonor-s15.rules` and replug the deck. Then open the repository in VS Code and run **Dev Containers: Reopen in Container**. See `.devcontainer/README.md` for full setup, USB passthrough notes, and browser flows.

## Quick start: connect and handle events

`StreonorS15.request()` must be called directly from the click task, before unrelated asynchronous work, so the browser preserves user activation.

```ts
import { StreonorS15 } from '@h-arnold/streonor-s15-webhid';
import type { S15DeckSnapshot } from '@h-arnold/streonor-s15-webhid';

const connectButton = document.querySelector<HTMLButtonElement>('#connect');
if (connectButton === null) {
  throw new Error('Missing #connect button');
}

function reportError(error: unknown): void {
  console.error(error);
}

function setupDeck(deck: StreonorS15): void {
  let snapshot: S15DeckSnapshot | undefined;

  deck.onKey((event) => {
    console.log(event.wireKey, event.row, event.col, event.pressed);
  });

  deck.onDisconnect(() => {
    // Runs while the session is disconnected; captureSnapshot() is still valid.
    snapshot = deck.captureSnapshot();
    console.log('Deck disconnected');
  });

  deck.onReconnect(() => {
    // The replacement is open and input is attached, but restoration has not run yet.
    const saved = snapshot ?? deck.captureSnapshot();
    void deck.restoreSnapshot(saved)
      .then(() => {
        console.log('Deck restored');
      })
      .catch(reportError);
  });

  // Background reconnect and keep-alive failures. Foreground commands reject directly.
  deck.onError(reportError);
}

connectButton.addEventListener('click', () => {
  // Keep request() directly in this user-activation task.
  const request = StreonorS15.request();
  void request.then(setupDeck).catch(reportError);
});
```

Every `onKey`, `onDisconnect`, `onReconnect`, and `onError` registration returns an unsubscribe function.

`onReconnect` is a lifecycle notification, not a restoration-complete event. Listener return values are ignored; an async listener must catch its own errors. The promise returned by `restoreSnapshot()` is the completion/failure signal for restoration.

## Restore saved permission

Saved permission does not require the chooser, but still requires a secure context and a presently visible device:

```ts
const deck = await StreonorS15.restore();
if (deck === undefined) {
  // No saved, usable S15 interface. Show the Connect button.
} else {
  setupDeck(deck);
}
```

`restore()` is static saved-permission discovery. It is unrelated to the instance method `restoreSnapshot()`, which reinitializes and repaints a deck.

Initial `request()`, `restore()`, and `open()` do **not** send wake, brightness, clear, keep-alive, or image commands.

## Select among multiple decks

Implicit request/restore rejects multiple usable decks with `AMBIGUOUS_DEVICE`. List the validated candidates, let the application or user choose, and open that explicit `HIDDevice`:

```ts
import { StreonorS15 } from '@h-arnold/streonor-s15-webhid';
import type { S15DeviceCandidate } from '@h-arnold/streonor-s15-webhid';

const candidates = await StreonorS15.list();

async function openChosen(candidate: S15DeviceCandidate): Promise<StreonorS15> {
  return StreonorS15.open(candidate.device);
}

// Present candidates in application UI, then call openChosen(chosenCandidate).
```

Do not use `navigator.hid.getDevices()[0]`. The driver selects only USB `1500:3005` interfaces with a **top-level** usage `0xFFA0/0x0001`, and validates descriptor-derived report ID zero, 512-byte input, and 1024-byte output reports. The boot keyboard interface is never selected.

## Initialization and commands

A power-cycled deck may not emit key input until the application initializes it. The validated native-style sequence is:

```ts
await deck.wake();
await deck.setBrightness(80);
await deck.clearAll(); // CLE 0xFF + STP; blanks the panel
```

The exact minimum subset needed by every firmware has not been established; use the full validated sequence when initialization is required. `restoreSnapshot()` performs this sequence and image restoration as one serialized queue entry.

| Method | Behavior |
| --- | --- |
| `wake()` | Sends `DIS`. |
| `setBrightness(percent)` | Sends `LIG` with an integer from 0–100. On the validated unit, 0 is dim, not off. |
| `clearKey(wireKey)` | Sends only that key's `CLE`, for keys 1–18. No `STP` is implicit; call `refresh()` when an explicit commit is desired. Use `clearAll()` for a full-panel clear. |
| `clearAll()` | Sends `CLE 0xFF` followed by `STP` in one queue entry. |
| `refresh()` | Sends `STP`. |
| `keepAlive()` | Sends one optional `CONNECT` report. |
| `startKeepAlive(intervalMs = 10_000)` | Starts optional periodic `CONNECT` writes. Disabled by default. |
| `stopKeepAlive()` | Stops the timer. Disconnect, fault, and close also stop it. |
| `close()` | Invalidates queued work, removes listeners/timers, and closes the device. Idempotent. |

The validated firmware did not require keep-alive. It remains available as an explicit option, not an unconditional background side effect.

### Connection states

`deck.state` is one of `open`, `disconnected`, `reconnecting`, `faulted`, `closing`, or `closed`. `deck.opened` is true only for an open session whose current `HIDDevice.opened` is also true. `deck.info` describes the active validated interface.

Commands reject with `INVALID_STATE` when the session is not open or when a generation change interrupts queued work.

After a physical disconnect, the driver invalidates pending work, stops keep-alive, and removes the old input listener. A matching connect reopens the same object or one unambiguous replacement, attaches input to the replacement, and then emits `onReconnect`. An ambiguous replacement reports `RECONNECT_FAILED` through `onError`; use `list()` and `open()` when the application must choose among multiple decks.

## Images

Main keys `1–15` use 95×95 JPEGs. Strip zones `16–18` use 82×82 JPEGs and are display-only on the validated unit. Raw JPEG data is limited to 65,535 bytes and must contain SOI/EOI markers.

### Raw JPEG: no transform

```ts
const jpeg = new Uint8Array(await jpegBlob.arrayBuffer());
await deck.setKeyJpeg(1, jpeg);

await deck.setKeyJpgs([
  { wireKey: 1, jpeg: firstJpeg },
  { wireKey: 16, jpeg: stripJpeg },
]);
```

`setKeyJpeg()` sends BAT with a big-endian 16-bit length, 1024-byte chunks, and `STP`. `setKeyJpgs()` sends multiple images with one final `STP`. Raw bytes are not resized or rotated. The deck natively rotates incoming JPEGs 90° clockwise, so an untransformed source can appear sideways.

### Browser sources: resize, rotate, and encode

```ts
await deck.setKeyImage(1, canvasOrImageBitmapOrBlob, { quality: 0.92 });

await deck.setKeyImages([
  { wireKey: 1, source: firstSource },
  { wireKey: 16, source: stripSource },
]);
```

`S15ImageSource` is `CanvasImageSource | Blob`. The convenience path decodes with `createImageBitmap`, resizes to a square, rotates 90° counter-clockwise, encodes JPEG using `OffscreenCanvas` or a document canvas, and uploads the result. Quality defaults to `0.92` and must be from 0–1. This is the path validated to display the original source upright on the reference deck.

`setKeyImages()` encodes the complete batch before its first write. Encoding happens **before** the resulting transaction enters the write queue; await convenience uploads when strict invocation ordering with later writes is required.

The bitmap created by the driver is closed on success and failure. Browser encoder output is validated before any image transaction is written.

## Physical key input

```ts
deck.onKey((event) => {
  console.log({
    wireKey: event.wireKey,
    row: event.row,
    col: event.col,
    state: event.state,   // 0 or 1
    pressed: event.pressed,
  });
});
```

The physical layout is:

```text
13 10  7  4  1 | 16
14 11  8  5  2 | 17
15 12  9  6  3 | 18
```

All 15 main keys produced press and release events during hardware validation. Strip zones did not produce input.

Transport input is report ID zero and exactly 512 bytes, with `ACK\0\0OK\0\0`, key at byte 9, and state at byte 10. The device listener ignores other report sizes and malformed/unknown keys.

The separately exported `parseKeyReport(reportId, data)` is a bounded **minimal-payload parser**: it accepts valid data as short as 11 bytes. That helper-level boundary is not a declaration that short USB transport reports are valid; `StreonorS15` enforces the full 512-byte transport report before calling it.

## Snapshots and reconnect restoration

`captureSnapshot()` returns defensive copies of the last successfully completed output state written through that driver instance:

```ts
interface S15DeckSnapshot {
  readonly brightness: number | undefined;
  readonly images: readonly S15JpegImage[];
}
```

- Images contain actual wire JPEG bytes and are sorted by wire key.
- Later writes to the same key replace earlier cached images.
- `clearKey()` removes that key; `clearAll()` empties the image cache.
- Wake and refresh do not change the snapshot.
- Cache updates occur only after the complete queued operation succeeds.

`restoreSnapshot(snapshot, fallbackBrightness = 80)` sends wake, brightness, clear-all + STP, then the saved images with one final STP. Saved brightness, including 0, wins over the fallback. An empty image list performs initialization only.

Snapshots have important limits:

- They are per-instance and in-memory; reloads and new instances start empty.
- They are not hardware framebuffer reads and cannot capture changes made by other owners.
- After a partial restoration failure, the physical panel may be inconsistent while the retained snapshot still describes the last successful driver operations.
- Restoration requires an `open` session. After a transport fault, close and explicitly reconnect before restoring.

## Errors and transport failures

`S15Error` provides a stable `code` and optional `cause`. Codes are:

`WEBHID_UNAVAILABLE`, `DEVICE_NOT_FOUND`, `AMBIGUOUS_DEVICE`, `INVALID_INTERFACE`, `INVALID_STATE`, `OPEN_FAILED`, `CLOSE_FAILED`, `RECONNECT_FAILED`, `TRANSPORT_ERROR`, `INVALID_IMAGE`, and `IMAGE_ENCODE_FAILED`.

`S15TransportError` additionally provides:

- `operation`: the public operation being written.
- `reportIndex`: zero-based failed report index.
- `reportCount`: total reports in that transaction.
- `cause`: the underlying browser/transport error.

Argument validation uses `RangeError` or `TypeError`. Foreground command failures reject their caller and do not emit background `onError`. `onError` is for background reconnect and keep-alive failures.

Output transactions are serialized so image chunks and commit reports cannot interleave with other writes. A write failure faults the session because a partial image can leave firmware expecting more chunks; later queued work is rejected rather than written into an unsafe transaction.

Every output uses:

```ts
await device.sendReport(0, payload1024);
```

The payload contains exactly 1024 bytes with **no hidraw-style leading zero** in `data`. Do not use `receiveFeatureReport(1)` as a firmware check.

## Diagnostic demo

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:5173` in desktop Chromium. The page is intentionally utilitarian and driver-only. It provides:

- Connect, saved-permission Restore, and Close.
- Granted-interface and descriptor logging.
- Wake, brightness, individual/full clear, refresh, and keep-alive controls.
- Individual and batch image uploads, raw-versus-transformed orientation checks, and canvas/image/bitmap/blob sources.
- Physical key-event and coverage logging.
- Automatic disconnect capture and reconnect initialization/restoration.

For reconnect testing, establish a known panel state, unplug the deck, and replug it **with USB forwarding restored to the browser's VM**. The demo captures on disconnect, then initializes and restores on reconnect. Initialization blanks the panel before saved images are reuploaded. Reloading the page loses the snapshot.

If a synthetic DevTools `requestDevice()` call returns an empty chooser, use the actual Connect button and inspect the visible chooser. Automation can lose user activation; an empty synthetic result is not by itself evidence of a driver or hardware filtering bug.

## Tests and checks

```sh
npm run typecheck
npm run lint
npm run test
npm run build
npm run check       # runs all four in sequence
```

The Vitest suite uses fake `HID`/`HIDDevice` transports and mocked browser image primitives. It covers codecs, interface selection, discovery, lifecycle, input parsing, queue ordering, transport failures, keep-alive, snapshots, reconnect restoration, and image transform/error handling.

Mocked tests do not prove physical panel appearance, firmware timing, or USB forwarding. Re-run the diagnostic on hardware after changing protocol, image, or lifecycle behavior.

### Hardware validation boundary

The implementation was exercised on the reference S15 unit (native evidence identifies firmware `V3.S15.02.012`) with desktop Chromium on Linux. Validated behavior includes discovery and descriptors, open/close/restore, wake and brightness, all 18 image zones and orientation, raw versus convenience images, all 15 main-key press/release events, individual/full clearing, invalid-JPEG rejection without writes, optional CONNECT, new-`HIDDevice` reconnect, and byte-identical snapshot restoration with input afterward.

Other firmwares and browsers must be separately validated. Family-derived `HAN`, `MOD`, `LOG`, restore-logo, BE32 image headers, and GIF support are intentionally outside this MVP.

## Repository map

- `src/index.ts`: public entry point.
- `src/device.ts`: session, queue, lifecycle, commands, and snapshots.
- `src/interface.ts`: strict WebHID discovery and descriptor validation.
- `src/protocol.ts`: report codecs, image chunking, and key-report parsing.
- `src/image.ts`: browser decode/resize/rotation/JPEG encoding.
- `src/model.ts`: identity, key layout, and image sizes.
- `src/errors.ts`: public error types and codes.
- `dev/main.ts` and `index.html`: driver-only diagnostic host.
- `tests/`: fake-transport, protocol, lifecycle, snapshot, and browser-adapter tests.

## Guidance for coding agents

1. Read `AGENTS.md` before changing the repository and preserve its strict TypeScript/ESM settings and scope.
2. In the provided workspace, treat `../reverse-engineer-s15` and its `refs/` as read-only evidence. Follow the WebHID assessment over native hidraw framing.
3. Preserve the four-field filter, top-level usage validation, report ID zero, 512/1024-byte reports, and unprefixed 1024-byte `sendReport` payloads.
4. Keep application actions, audio, profiles, mapping, tile designs, UI state, and adapters out of the driver.
5. Add or update tests with implementation changes. Do not weaken strict lint rules or replace real assertions with mocks that claim hardware proof.
6. Run `npm run check` and review the diff. Development happens in the devcontainer as root under rootless Docker (container root maps to the host user), so no ownership fix-up is needed there; when working directly on the host, keep files owned by the host user.
7. For hardware work, stop other deck owners, use a secure-context desktop Chromium session, and obtain visual/user confirmation where panel behavior matters.

## License

No legal license has been selected for this repository yet.
