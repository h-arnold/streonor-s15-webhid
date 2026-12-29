# AGENTS.md

## Workspace and scope

Development happens in the VS Code devcontainer defined in `.devcontainer/`.
This is the driver repository.
Build a framework-independent TypeScript/ESM WebHID library for the Streonor
S15 (USB `1500:3005`) that browser apps bundle. Node is development tooling
only.

Cover discovery/lifecycle, interface selection, key events, images, brightness,
clear/commit, and transport errors. Do not add soundboard actions, audio, profiles,
key-to-action mapping, tile designs, application UI/state, or adapters.

Treat `../reverse-engineer-s15` as a **read-only reference**; do not implement or
commit driver changes there. Its `refs/` directory is also read-only.

## Repository layout

- `src/`: driver library; public entry `src/index.ts` (currently a scaffold).
- `dev/` and `index.html`: driver-only Vite diagnostic host, not a soundboard demo.
- `tests/`: unit tests, including codecs/parsers and fake-`HIDDevice` transport tests.
- `dist/` and `node_modules/`: generated and git-ignored.
- `*.config.ts`, `tsconfig*.json`, `package.json`: tooling; preserve strict TS/ESLint settings.

## Read-only reference map

Paths below are relative to `../reverse-engineer-s15` (a host path; it is not
mounted into the devcontainer by default — see `.devcontainer/README.md`):

- `docs/webhid-feasibility.md`: **start here** for WebHID transport, implementation
  invariants, API boundaries, and the hardware validation plan.
- `docs/protocol.md`: CRT commands/key map. Use **“Validated on this unit”**; earlier
  sections contain family assumptions and stale open questions.
- `docs/device.md` and `captures/`: unit identity, interfaces, descriptors, and evidence.
- `src/streonor_s15/{crt.py,deck.py,hid.py}`: native implementation to port selectively,
  not to copy with its hidraw framing or locking unchanged.

Follow the WebHID assessment over native-transport notes: select `1500:3005` with
top-level usage `0xFFA0/0x0001`, never assume `devices[0]`, and use
`sendReport(0, payload1024)` without hidraw's leading zero. Do not use
`receiveFeatureReport(1)` as a firmware check. Keep family-derived commands out of the
MVP unless separately validated.

## Commands and conventions

- Work inside the devcontainer (`.devcontainer/`); it runs as `root` under rootless
  Docker, which maps container root to the host user, so workspace files stay
  host-user-owned and no `chown` step is needed. Node `26.15.1` and npm `12.2.3`
  are installed in the image, pinned by `.nvmrc` and `package.json`.
- Run `npm ci` and `npm run check`. `npm run dev` serves `http://127.0.0.1:5173`
  (forwarded to the host by the devcontainer).
- Chromium is `/usr/bin/chromium` in the container; Playwright MCP is configured via
  `.vscode/mcp.json` and `.devcontainer/playwright-mcp.config.json`. WebHID requires
  desktop Chromium and a secure context. Stop all other deck owners before hardware
  tests.
- USB passthrough bind-mounts the host `/dev/bus/usb` into the container; the host
  udev rule `.devcontainer/99-streonor-s15.rules` must be installed and the deck
  replugged after installing it. See `.devcontainer/README.md` for setup and
  troubleshooting.
- Add tests with implementation, keep diagnostics driver-only, review with git, and
  commit coherent work.
