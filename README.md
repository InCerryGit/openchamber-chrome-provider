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
| Mobile & CJK IME usability | Basic canvas | Adaptive 76px toolbar, inline local IME input bar, `scroll`/`drag` mode toggle, HiDPI DPR scaling |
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

### 1. Clone and build

```bash
git clone https://github.com/InCerryGit/openchamber-chrome-provider.git /opt/openchamber-chrome-provider
cd /opt/openchamber-chrome-provider
npm install
npm run build
```

### 2. Install in OpenChamber

1. Open OpenChamber → **Settings → Extensions**.
2. Add the local directory path (e.g. `/opt/openchamber-chrome-provider`).
3. Approve the requested `service` and `exec` permissions when prompted.

### 3. Switch the active browser provider

In your OpenChamber `settings.json`, set:

```json
{
  "browserProvider": "chrome-provider"
}
```

Reload OpenChamber—the **Chrome** panel will appear in your workspace, and Agent `openchamber_web` calls will route to your persistent Chrome instance.

---

## Configuration (Environment Variables)

All settings are optional and have sensible cross-platform defaults:

| Variable | Default | Description |
| --- | --- | --- |
| `OPENCHAMBER_CHROME_BIN` | Auto-detected | Explicit path to Chrome/Chromium binary (also supports legacy `CHROME_PATH`). |
| `OPENCHAMBER_CHROME_HEADLESS` | `auto` | `auto` (use private `Xvfb` or `DISPLAY` on Linux, else headless), `true` (always headless), or `false` (require headed display). |
| `OPENCHAMBER_CHROME_GPU` | `auto` | `auto` (detect WSL2 D3D12 or Linux EGL, fallback to software), `on`, or `off`. |
| `OPENCHAMBER_CHROME_PROXY` | *(none)* | Optional HTTP/SOCKS proxy URL passed to Chrome (e.g. `http://127.0.0.1:7890`). |
| `OPENCHAMBER_CHROME_ARGS` | *(none)* | Extra whitespace-separated Chrome CLI flags. |
| `OPENCHAMBER_CHROME_DEFAULT_URL` | *(blank)* | Default URL opened when creating a new tab from the toolbar. |
| `OPENCHAMBER_CHROME_MAX_TABS` | `20` | Maximum concurrent open tabs (`2..100`). |
| `TZ` | Host timezone (fallback `UTC`) | Browser timezone ID. |

Persistent data is stored under `${OPENCHAMBER_SERVICE_DATA_DIR}` (provided by OpenChamber):
- `chrome-profile/` — Chrome user data directory (cookies, localStorage, sessions)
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
