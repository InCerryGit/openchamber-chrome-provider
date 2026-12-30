# Changelog

All notable changes to `openchamber-chrome-provider` are documented in this file.

## [Unreleased]

### Added
- **Cross-Platform Idempotent Installer (`scripts/install.mjs` / `bin.openchamber-chrome-provider`)**: Supports `--check`, `--json`, `--no-switch`, `--install-deps`, `--config-dir`, `--openchamber-root`, and `uninstall`; auto-detects `@openchamber/web` to register the extension, grant the `service` capability, and safely update `settings.json` without losing existing user settings.
- **AI Agent Installation Runbook**: Added copy-paste user prompts and step-by-step Agent installation & smoke-test instructions to both `README.md` and `README.zh-CN.md`.

## [1.0.0] - 2026-12-30

### Added
- **Persistent Real Chrome Browser Provider**: Implements all 12 OpenChamber `BROWSER_CONTROL_ACTIONS` (`browser.open`, `snapshot`, `click`, `type`, `select`, `scroll`, `back`, `forward`, `inspect`, `capture`, `resize`, `close`) backed by a persistent Chrome profile (`launchPersistentContext`) with zero `navigator` prototype tampering.
- **Live Shared Surface Streaming**: CDP `Page.startScreencast` JPEG streaming with viewer keep-alive (no idle freeze while actively watched; auto-stops after 8s with no viewers), `smooth`/`hd` quality modes, pointer move coalescing, wheel coalescing, and multi-click (`clickCount` 1–3) detection.
- **Stale Frame Protection (`409 Conflict`)**: Tracks frame sequence and tab/viewport epoch (`x-surface-frame-seq`) to reject stale clicks after tab switches or viewport resizes.
- **Sensitive Input Isolation**: Excludes `input[type="password"]` and sensitive `autocomplete` fields (`current-password`, `new-password`, `one-time-code`, `cc-number`, `cc-csc`) from Agent snapshots, inspect output, and remote clipboard reads.
- **Adaptive 76px Browser Toolbar & Mobile Support**:
  - Two-row desktop toolbar with incremental tab strip updates, Agent tab badge + one-click follow chip, native `alert`/`confirm`/`prompt` inline dialog handler, and dismissible error banner.
  - Narrow-screen (`<= 640px`) responsive layout with `>= 34px` touch targets and a "More" (`⋯`) overlay housing secondary actions and full tab switching.
  - Inline local IME text input overlay (`POST /ui/type`) for Chinese/CJK IME and mobile soft keyboards.
  - Touch `scroll` / `drag` mode toggle (`POST /ui/input-mode`) converting drags into smooth wheel scrolling while preserving taps (`<= 6px`).
  - HiDPI DPR-aware logical viewport scaling (`1..3`) with accurate frame-to-CSS coordinate mapping and automatic viewport sync on tab switch.
- **File Download & Upload Loop**:
  - Captures Chrome downloads into `${OPENCHAMBER_SERVICE_DATA_DIR}/downloads` with path-traversal sanitization, retention pruning, binary retrieval (`GET /ui/downloads/:id`), and one-click host path copy fallback.
  - Handles web `filechooser` prompts (`POST /ui/upload`) via OpenChamber `serviceBytes` binary transfer (up to 64 MiB) with auto-cancel timeout and temp cleanup.
- **Cross-Platform Portability & Configuration**: Auto-detects Chrome/Chromium binaries across Linux/macOS/Windows, private `Xvfb` + optional WSL2 D3D12 / Linux EGL GPU acceleration with automatic software fallback, plus full `OPENCHAMBER_CHROME_*` environment variable controls.
- **Automated Test Suite & CI**: Zero-dependency `node:test` unit tests (`npm test`), offline local-fixture E2E suite (`npm run test:e2e`), and GitHub Actions workflow.
