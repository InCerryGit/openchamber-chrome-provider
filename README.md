# openchamber-chrome-provider

English | [简体中文](./README.zh-CN.md)

A persistent, real-Chrome browser provider and live **Shared Surface** extension for [OpenChamber](https://github.com/openchamber-ai/openchamber).

Run a real Google Chrome / Chromium instance on your Linux server, WSL2 workstation, or macOS host with persistent cookies and login sessions—while AI agents control it via `openchamber_web` and you watch or take over live from any desktop or mobile browser (for QR code logins, 2FA, CAPTCHAs, or manual inspection) without losing tabs when switching devices.

---

## Why `openchamber-chrome-provider`?

| Capability | OpenChamber Built-in Browser | `openchamber-chrome-provider` |
| --- | --- | --- |
| Where Chrome runs | Local / ephemeral browser context | Persistent host Chrome profile (`launchPersistentContext`) |
| Cookies & login state across devices | Tied to client / session | Stored on server; survives laptop sleep & device switches |
| Real Chrome binary & anti-bot hygiene | Headless / bundled | Official Chrome/Chromium, headed via private `Xvfb`, no `navigator` tampering |
| GPU hardware acceleration | Software | Auto-detects WSL2 D3D12 (`/dev/dxg`) & Linux EGL (`/dev/dri/renderD*`), auto-fallback |
| Mobile & CJK IME usability | Basic canvas | Adaptive 76px toolbar, inline local IME input bar, `scroll`/`drag` mode toggle, HiDPI DPR scaling, `50%`–`200%` zero-injection page zoom, low-latency `smooth` (`maxEdge: 960`, q=52) / `hd` streaming |
| Native dialogs, downloads & uploads | Limited | Inline `alert`/`confirm`/`prompt` bar, download manager, `filechooser` upload (up to 64 MiB) |
| Sensitive field isolation | Standard | Excludes passwords, OTPs, and card inputs from Agent snapshots & clipboard |

---

## Architecture

```text
+-------------------------------------------------------------------+
| OpenChamber Client (Desktop / Mobile Browser)                     |
|  +-----------------------------+  +----------------------------+  |
|  | 76px Top Toolbar (panel/)   |  | Shared Surface Canvas      |  |
|  | Tabs, URL, IME, Scroll/Drag |  | Live JPEG Frames + Input   |  |
|  +-------------+---------------+  +-------------+--------------+  |
+----------------|--------------------------------|-----------------+
                 | host.serviceRequest (/ui/*)    | /surface/{frame,input,resize,control,clipboard}
                 v                                v
+-------------------------------------------------------------------+
| OpenChamber Host Server (Auth, Proxy, Agent openchamber_web)      |
+----------------|--------------------------------|-----------------+
                 | Bearer Token (127.0.0.1:$PORT) | POST /browser-control
                 v                                v
+-------------------------------------------------------------------+
| openchamber-chrome-provider (service/main.js)                     |
|  - BrowserManager: Persistent Profile, Xvfb/GPU, Tabs, Dialogs,   |
|                    Downloads, FileChoosers                        |
|  - SurfaceManager: CDP Page.startScreencast, 409 Stale Guard,     |
|                    Wheel/Move Coalescing, Scroll/Drag, Multi-Click|
|  - BrowserActions: All 12 BROWSER_CONTROL_ACTIONS                 |
+--------------------------------|----------------------------------+
                                 | CDP + Playwright Core
                                 v
+-------------------------------------------------------------------+
| Real Google Chrome / Chromium (Persistent Profile on Disk)        |
+-------------------------------------------------------------------+
```

---

## Requirements

- **OpenChamber**: `>= 2.12.0`
- **Node.js**: `>= 20`
- **Browser**: Google Chrome or Chromium (`google-chrome-stable`, `google-chrome`, `chromium`, `chromium-browser`, or macOS Google Chrome)
- **Optional (Linux / WSL2)**:
  - `xvfb` (`sudo apt install xvfb`) — enables real headed Chrome without a desktop window
  - Mesa D3D12 (`/dev/dxg` + `/dev/dri/renderD*` on WSL2) or Linux DRI (`/dev/dri/renderD*`) — enables GPU-accelerated rendering automatically

---

## Installation & Setup

### 🤖 Install with an AI Agent (Recommended)

Send this single prompt directly to your AI Agent inside OpenChamber:

> Install and configure `https://github.com/InCerryGit/openchamber-chrome-provider` as my OpenChamber Chrome browser provider following its README Agent Runbook. Ask me before installing any system packages (like Chrome or Xvfb), then run a quick `openchamber_web` smoke test and report the result.

#### Agent Runbook

If you are an AI Agent executing this installation, follow these exact steps:

1. **Clone and install runtime dependencies** into a persistent directory (e.g. `~/.local/share/openchamber-chrome-provider` or `/opt/openchamber-chrome-provider`):
   ```bash
   git clone https://github.com/InCerryGit/openchamber-chrome-provider.git ~/.local/share/openchamber-chrome-provider
   cd ~/.local/share/openchamber-chrome-provider
   npm install --omit=dev
   ```
   *(Prebuilt `service/main.js` and `panel/main.js` bundles are included in the repository; run `npm install && npm run build` only if building from modified source.)*

2. **Run the read-only preflight check**:
   ```bash
   node scripts/install.mjs --check --json
   ```
   Inspect the JSON output (`ok`, `chromeBinary`, `xvfbPath`, `gpuBackend`, `openchamberRoot`, `nextSteps`).

3. **Handle missing system dependencies (ask user first)**:
   - **Local mode (default)**: If `chromeBinary` is `null` or Linux is missing optional `xvfbPath`, **do not run `sudo` or system package managers without explicit user approval**. Show the exact command from `nextSteps` and proceed once approved.
   - **Docker Selkies mode (optional full 60fps WebRTC Chrome)**: If the user wants the full remote Chrome experience (`dockerPath` present), copy `docker/.env.example` to `docker/.env`, ask the user to set a strong `PASSWORD`, start the stack with `docker compose -f docker/docker-compose.yml up -d`, and pass `--cdp-url http://127.0.0.1:9222 --viewer-url https://<your-host>:3001` (or your `/browser/` reverse-proxy URL) to step 4.

4. **Register extension, grant `service` capability, and activate provider** (idempotent):
   ```bash
   # Default local mode:
   node scripts/install.mjs --json

   # Or connect to external / Docker Selkies Chrome over CDP:
   node scripts/install.mjs --json \
     --cdp-url http://127.0.0.1:9222 \
     --viewer-url https://your-domain.example.com/browser/
   ```
   Useful flags:
   - `--cdp-url <url>`: Connect to an external Chrome CDP endpoint (persisted in `${configDir}/guest-data/chrome-provider/config.json`) and probe `/json/version`.
   - `--viewer-url <url>`: Show a **完整 Chrome ↗** button in the toolbar to open the full Selkies / remote Chrome window.
   - `--clear-cdp`: Remove `cdpUrl` and `viewerUrl` from `config.json` and switch back to local mode.
   - `--no-switch`: Register the extension without changing `browserProvider` in `settings.json`.
   - `--config-dir <dir>`: Override OpenChamber's config directory (defaults to `$OPENCHAMBER_CONFIG_DIR`, `%APPDATA%\openchamber` on Windows, or `~/.config/openchamber`).
   - `--openchamber-root <dir>`: Specify `@openchamber/web` root if auto-detection reports `registered: false`.

5. **Verify end-to-end and report**:
   - If `registered` is `false`, instruct the user to add `extensionPath` in OpenChamber → **Settings → Extensions** and approve the `service` capability.
   - Ask the user to reload OpenChamber (or restart the OpenChamber server if the panel has not appeared yet).
   - Run a smoke test using `openchamber_web`: call `browser.open` on `https://example.com`, verify the page loads without error, then call `browser.close` to close the test tab.
   - Report `chromeBinary`, `gpuBackend`, `registered`, `switchedProvider`, and the smoke test outcome.

---

### Manual Installation

#### 1. Clone and install dependencies

```bash
git clone https://github.com/InCerryGit/openchamber-chrome-provider.git ~/.local/share/openchamber-chrome-provider
cd ~/.local/share/openchamber-chrome-provider
npm install --omit=dev
```

#### 2. Register and enable (one command)

```bash
node scripts/install.mjs
```

This idempotently registers the extension in OpenChamber's `extensions.json`, grants the `service` capability, and sets `"browserProvider": "chrome-provider"` in `settings.json` while preserving all existing settings.

*(Prefer the UI? Open OpenChamber → **Settings → Extensions**, add the local directory path, approve `service` / `exec` permissions, and set `"browserProvider": "chrome-provider"` in `settings.json`.)*

Reload OpenChamber—the **Chrome** panel will appear in your workspace, and Agent `openchamber_web` calls will route to your persistent Chrome instance.

### Uninstall

```bash
node scripts/install.mjs uninstall
```

This unregisters `chrome-provider` and restores `browserProvider` to `"builtin"` (if it was set to `"chrome-provider"`). Your persisted `chrome-profile/` data directory is preserved.

---

## Operating Modes (Local / Docker Selkies + CDP / BYOC)

| Mode | Best for | Setup |
| --- | --- | --- |
| **1. Local Persistent Chrome (Default)** | Zero-Docker setup, lightweight sidebar preview + Agent control | `node scripts/install.mjs` |
| **2. Docker Selkies Chrome + CDP (Recommended for Full Desktop)** | Full 60fps WebRTC Chrome, audio, native clipboard/IME, extensions, plus sidebar preview + toolbar **完整 Chrome ↗** button | `docker/docker-compose.yml` + `--cdp-url http://127.0.0.1:9222 --viewer-url ...` |
| **3. Bring Your Own Chrome (BYOC)** | Connecting OpenChamber to an already-running Chrome started with `--remote-debugging-port=9222` | `node scripts/install.mjs --cdp-url http://127.0.0.1:9222` |

### Docker Selkies Quick Start

```bash
cd ~/.local/share/openchamber-chrome-provider/docker
cp .env.example .env
# Edit .env and set a strong PASSWORD!
docker compose up -d
cd ..
node scripts/install.mjs \
  --cdp-url http://127.0.0.1:9222 \
  --viewer-url https://<your-host>:3001
```

> **Security note**: `docker/docker-compose.yml` launches `lscr.io/linuxserver/chrome` with `--user-data-dir=/config/chrome-cdp --remote-debugging-port=9223` (required on Chrome 136+) and forwards CDP through an `alpine/socat` sidecar bound strictly to **`127.0.0.1:9222`** on the host. Never expose port `9222` to `0.0.0.0`.
>
> In CDP mode, stopping or restarting OpenChamber releases local CDP sessions only and **never kills your external Chrome**.

### Same-Domain Reverse Proxy (`/browser/`)

Expose Selkies under the same HTTPS domain as OpenChamber (uncomment `127.0.0.1:3000:3000` in `docker/docker-compose.yml`) so mobile & desktop clients need no extra public port:

**Nginx**
```nginx
location /browser/ {
    proxy_pass http://127.0.0.1:3000/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 86400;
}
```

**Caddy**
```caddyfile
handle_path /browser/* {
    reverse_proxy 127.0.0.1:3000
}
```

**Traefik (Dynamic YAML)**
```yaml
http:
  routers:
    chrome-browser:
      rule: "Host(`openchamber.example.com`) && PathPrefix(`/browser`)"
      middlewares: ["chrome-strip"]
      service: chrome-browser
  middlewares:
    chrome-strip:
      stripPrefix:
        prefixes: ["/browser"]
  services:
    chrome-browser:
      loadBalancer:
        servers:
          - url: "http://127.0.0.1:3000"
```

---

## Configuration (Environment Variables)

All settings are optional and have sensible cross-platform defaults. Environment variables override persisted `${OPENCHAMBER_SERVICE_DATA_DIR}/config.json`:

| Variable | Default | Description |
| --- | --- | --- |
| `OPENCHAMBER_CHROME_CDP_URL` | *(from `config.json` or none)* | External Chrome CDP URL (`http://`, `https://`, `ws://`, `wss://`). Setting this switches to `cdp` mode. |
| `OPENCHAMBER_CHROME_VIEWER_URL` | *(from `config.json` or none)* | Optional full Chrome viewer URL (`http://` / `https://`) shown as **完整 Chrome ↗** in the toolbar. |
| `OPENCHAMBER_CHROME_BIN` | Auto-detected | Explicit path to Chrome/Chromium binary (also supports legacy `CHROME_PATH`). |
| `OPENCHAMBER_CHROME_HEADLESS` | `auto` | `auto` (use private `Xvfb` or `DISPLAY` on Linux, else headless), `true` (always headless), or `false` (require headed display). |
| `OPENCHAMBER_CHROME_GPU` | `auto` | `auto` (detect WSL2 D3D12 or Linux EGL, fallback to software), `on`, or `off`. |
| `OPENCHAMBER_CHROME_PROXY` | *(none)* | Optional HTTP/SOCKS proxy URL passed to Chrome (e.g. `http://127.0.0.1:7890`). |
| `OPENCHAMBER_CHROME_ARGS` | *(none)* | Extra whitespace-separated Chrome CLI flags. |
| `OPENCHAMBER_CHROME_DEFAULT_URL` | *(blank)* | Default URL opened when creating a new tab from the toolbar. |
| `OPENCHAMBER_CHROME_MAX_TABS` | `20` | Maximum concurrent open tabs (`2..100`). |
| `TZ` | Host timezone (fallback `UTC`) | Browser timezone ID. |

Persistent data is stored under `${OPENCHAMBER_SERVICE_DATA_DIR}` (provided by OpenChamber):
- `config.json` — Optional persisted `{ "cdpUrl", "viewerUrl" }` written by `scripts/install.mjs`
- `chrome-profile/` — Chrome user data directory in local mode (cookies, localStorage, sessions)
- `downloads/` — Downloaded files (sanitized filenames, pruned after 30 items or 24h)
- `uploads/` — Temporary staging for web `filechooser` uploads (cleaned on cancel/shutdown)

---

## Known Boundaries & Honest Limitations

1. **Frame Rate & Network RTT**: OpenChamber's Shared Surface uses single-frame HTTP long-poll (`GET /surface/frame?after=<seq>`). Effective FPS scales with your network round-trip time; it is designed for crisp interactive web apps, dashboards, QR logins, and debugging—not 60fps video gaming.
2. **No Audio Stream**: Shared Surface streams JPEG video frames only; browser audio is not forwarded.
3. **Guest Iframe Download Sandbox**: OpenChamber currently renders extension panels inside `<iframe sandbox="allow-scripts">` (without `allow-downloads`). While `GET /ui/downloads/:id` transfers file bytes via `serviceBytes`, browsers may block programmatic `<a download>` inside the sandboxed iframe. Every downloaded file is always safely saved on the host under `${OPENCHAMBER_SERVICE_DATA_DIR}/downloads`, and the **Downloads** overlay provides a one-click **Copy path** button as a guaranteed fallback.
4. **Native Touch Gestures & IME**: Remote canvas cannot directly invoke OS-level CJK IME composition or native pinch-zoom. Use the toolbar's **输入 (IME)** overlay for CJK/mobile text entry and the **拖拽/滚动 (Drag/Scroll)** toggle for touch scrolling.
5. **Human/Agent Control Arbitration**: While an Agent executes a `browser.*` tool call, `x-surface-agent-active` is flagged on frames. Stale human clicks from a previous tab or viewport generation are safely rejected with HTTP `409` to prevent accidental misclicks.

---

## Development & Testing

```bash
# Bundle service/main.js and panel/main.js
npm run build

# Run fast pure-logic unit tests (node:test)
npm test

# Build + unit tests
npm run verify

# Run full offline E2E integration tests against a local fixture server
npm run test:e2e
```

---

## License

[MIT](./LICENSE)
