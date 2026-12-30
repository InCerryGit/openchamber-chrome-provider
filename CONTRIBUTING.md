# Contributing to `openchamber-chrome-provider`

Thank you for your interest in improving `openchamber-chrome-provider`!

## Development Setup

Requirements:
- Node.js `>= 20`
- Google Chrome or Chromium installed locally (or specify `OPENCHAMBER_CHROME_BIN`)
- Optional on Linux: `xvfb` for headed Chrome rendering without a desktop session

```bash
npm install
npm run verify
```

## Project Structure

- `src/service/config.js` — Environment variable parsing, binary auto-detection, GPU backend detection, URL & filename sanitization.
- `src/service/browser-manager.js` — Persistent Chrome lifecycle, Xvfb/GPU launch, tab management, dialogs, downloads, and file choosers.
- `src/service/browser-actions.js` — Implementation of the 12 OpenChamber `BROWSER_CONTROL_ACTIONS`.
- `src/service/surface.js` — Shared surface CDP screencast, viewer keep-alive, stale frame `409` guard, input coalescing, scroll/drag mode, and multi-click handling.
- `src/service/main.js` — Authenticated localhost HTTP server (`127.0.0.1:$OPENCHAMBER_SERVICE_PORT`).
- `panel/index.html` & `src/panel/main.js` — 76px docked OpenChamber top toolbar UI.
- `scripts/build.mjs` — `esbuild` bundler producing `service/main.js` and `panel/main.js`.
- `tests/unit.test.mjs` — Fast pure-logic unit tests (`node:test`).
- `tests/e2e.test.mjs` — Offline end-to-end integration tests against a local fixture server.

## Testing & Verification

Before opening a pull request, run:

```bash
# Build bundles + run unit tests
npm run verify

# Run full local end-to-end integration tests (requires Chrome/Chromium)
npm run test:e2e
```

## Guidelines

1. **Preserve Anti-Bot Hygiene**: Do not inject `Object.defineProperty(navigator, ...)` scripts via `addInitScript`. Keep native Chrome behavior intact.
2. **Never Leak Secrets**: Keep `input[type="password"]` and sensitive `autocomplete` values excluded from Agent snapshots, inspect responses, logs, and clipboard reads.
3. **Keep Dependencies Lean**: Avoid adding heavy runtime dependencies; prefer Node built-ins and `playwright-core` + `@openchamber/sdk`.
4. **Update Built Bundles**: Run `npm run build` after modifying `src/` so local directory installs stay in sync.
