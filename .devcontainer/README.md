# Devcontainer

VS Code devcontainer for this repository, intended for **rootless Docker** on
the host. It provides the pinned Node/npm toolchain, Chromium for WebHID
hardware validation, the Playwright MCP server, and USB passthrough for the
Streonor S15 (`1500:3005`).

## Contents

- `devcontainer.json` — runs the container as **root** (required under
  rootless Docker: container root maps to your host user, while any other
  container user maps to an unmapped sub-uid and loses access to the
  bind-mounted workspace and USB device nodes), bind-mounts `/dev/bus/usb`,
  and forwards ports 5173 (Vite dev) and 4173 (preview).
- `Dockerfile` — based on `mcr.microsoft.com/devcontainers/javascript-node:26`;
  aligns Node `26.15.1` / npm `12.2.3` with `.nvmrc`/`package.json`, installs
  Chromium, `usbutils`, and the Playwright MCP server.
- `playwright-mcp.config.json` — Playwright MCP browser config: system
  Chromium at `/usr/bin/chromium`, `--no-sandbox` (mandatory as root),
  headless, with a persistent profile at `/root/.playwright-mcp-profile` so
  granted WebHID permissions survive across sessions.
- `99-streonor-s15.rules` — **host-side** udev rule (not used inside the
  container) that grants access to the deck's USB device nodes.
- `../.vscode/mcp.json` — registers the Playwright MCP server with VS Code
  (requires VS Code 1.101+; approve the workspace MCP config when prompted).

## Host prerequisites (one-time)

1. Rootless Docker and the VS Code
   [Dev Containers](https://marketplace.visualstudio.com/items?itemName=ms-vscode-remote.remote-containers)
   extension.
2. Install the udev rule so the deck's USB device nodes are accessible
   (rootless containers inherit host file permissions; host device nodes
   otherwise show up in the container read-only):

   ```sh
   sudo cp .devcontainer/99-streonor-s15.rules /etc/udev/rules.d/
   sudo udevadm control --reload-rules
   sudo udevadm trigger
   ```

   Then **unplug and replug the deck** and confirm it appears:

   ```sh
   lsusb | grep 1500:3005
   ```

3. Stop all other deck owners (vendor software, native drivers, other
   browser tabs) before hardware tests.

## Daily use

1. Open the repository in VS Code and run **Dev Containers: Reopen in
   Container**. The first build takes a few minutes (Chromium is large);
   `postCreateCommand` runs `npm ci`.
2. Run `npm run check` to verify the toolchain, and `npm run dev` to serve
   the driver diagnostics at `http://127.0.0.1:5173` (forwarded to the host
   automatically).
3. The workspace is mounted at `/workspaces/streonor-s15-webhid`. Files
   created there stay owned by your host user thanks to the rootless uid
   mapping — no `chown` step is needed.

## USB passthrough notes

- `runArgs` bind-mounts the host `/dev/bus/usb` into the container, allows
  the USB character-device major (189) through the device cgroup, and runs
  `--privileged`. The bind mount is a **live view**: unplugging and
  replugging the deck shows up in the container automatically — no container
  restart and no re-attach step like VM USB forwarding.
- Verify inside the container with `lsusb` (from `usbutils`): the deck must
  list as `1500:3005`. If it does not, check the host (`lsusb` outside the
  container), re-apply the udev rule, and replug.
- The sibling reference repository `../reverse-engineer-s15` is **not**
  mounted into the container. If you need it, add a read-only bind mount to
  `runArgs`, for example:

  ```jsonc
  "--volume", "${localWorkspaceFolder}/../reverse-engineer-s15:/workspaces/reverse-engineer-s15:ro"
  ```

## Browser flows for WebHID

WebHID needs a secure context (`http://127.0.0.1:5173` qualifies) and a
desktop Chromium with read/write access to the USB device nodes.

1. **Host browser (simplest for interactive validation).** Open the
   forwarded `http://127.0.0.1:5173` in your desktop Chromium on the host.
   The host browser uses the host's own USB access; the container only
   serves the dev server.
2. **In-container Chromium via Playwright MCP.** VS Code picks up
   `.vscode/mcp.json`, which starts `playwright-mcp` with
   `playwright-mcp.config.json`. The browser runs inside the container and
   reaches the deck through the bind-mounted `/dev/bus/usb`.
   - The WebHID **device chooser is a native browser dialog** and cannot be
     driven headless, so the initial `navigator.hid.requestDevice()` grant
     needs a headed browser (see below). After a grant, the persistent
     profile (`/root/.playwright-mcp-profile`) lets headless sessions
     enumerate granted devices via `navigator.hid.getDevices()` — the
     driver's `StreonorS15.restore()` path — without the chooser.
   - To run headed once for the initial grant, set `"headless": false` in
     `playwright-mcp.config.json` and add X11 forwarding to `runArgs`:

     ```jsonc
     "--volume", "/tmp/.X11-unix:/tmp/.X11-unix",
     "--env", "DISPLAY",
     // If X authorization fails, also mount your Xauthority:
     "--volume", "${localEnv:HOME}/.Xauthority:/root/.Xauthority:ro"
     ```

     Then rebuild the container and click through the chooser in the
     container's Chromium window.

## Troubleshooting

- **`lsusb` in the container does not list the deck** — check `lsusb` on the
  host first. If the deck is missing there too, it is unplugged or owned by
  another process. If it lists on the host but not in the container, the
  bind mount or device cgroup rule is missing (rebuild the container).
- **Permission denied when Chromium opens the deck** — the host udev rule is
  missing, or it was installed after the deck was plugged in; run
  `udevadm trigger` and replug.
- **Rebuild after changing the Dockerfile** — run **Dev Containers: Rebuild
  Container**. The persistent MCP profile under `/root` does not survive a
  rebuild.
