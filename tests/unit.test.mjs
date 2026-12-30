import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  buildInstallHints,
  mergeBrowserProviderSetting,
  mergeProviderConfig,
  parseCliArgs,
  resolveOpenChamberConfigDir,
  restoreBrowserProviderSetting,
} from '../scripts/install.mjs';
import {
  detectGpuBackend,
  extractCdpTarget,
  normalizeCdpUrl,
  normalizeUserUrl,
  normalizeViewerUrl,
  parseExtraArgs,
  parseGpuMode,
  parseHeadlessMode,
  parseMaxTabs,
  readChromeConfig,
  resolveChromeBinary,
  sanitizeDownloadFilename,
  sanitizeUrlForDisplay,
} from '../src/service/config.js';
import {
  BrowserManager,
  applyZoomToViewport,
  clampClientDpr,
  computeLogicalSurfaceSize,
  normalizeSurfaceDimensions,
  normalizeZoomPercent,
  stepZoomPercent,
} from '../src/service/browser-manager.js';
import {
  QUALITY_PRESETS,
  StaleInputError,
  checkFrameSeqStaleness,
  computeScreencastBounds,
  isScrollGesture,
  isSensitiveFieldMeta,
  mapFrameCoords,
} from '../src/service/surface.js';

test('normalizeUserUrl handles protocols, domains, localhost, and search queries', () => {
  assert.equal(normalizeUserUrl('https://example.com/path'), 'https://example.com/path');
  assert.equal(normalizeUserUrl('http://localhost:3000/app'), 'http://localhost:3000/app');
  assert.equal(normalizeUserUrl('localhost:8080/test'), 'http://localhost:8080/test');
  assert.equal(normalizeUserUrl('127.0.0.1:9000'), 'http://127.0.0.1:9000/');
  assert.equal(normalizeUserUrl('example.com'), 'https://example.com/');
  assert.equal(
    normalizeUserUrl('openchamber browser extension'),
    'https://www.bing.com/search?q=openchamber%20browser%20extension',
  );
  assert.equal(normalizeUserUrl('   '), null);
  assert.throws(() => normalizeUserUrl('javascript:alert(1)'), /Unsupported protocol/);
  assert.throws(() => normalizeUserUrl('file:///etc/passwd'), /Unsupported protocol/);
});

test('sanitizeDownloadFilename prevents path traversal and illegal characters', () => {
  assert.equal(sanitizeDownloadFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeDownloadFilename('..\\..\\secret.txt'), 'secret.txt');
  assert.equal(sanitizeDownloadFilename('report:2026*final?.pdf'), 'report_2026_final_.pdf');
  assert.equal(sanitizeDownloadFilename('...'), 'download.bin');
  assert.equal(sanitizeDownloadFilename(''), 'download.bin');

  const longName = `${'a'.repeat(150)}.tar.gz`;
  const sanitized = sanitizeDownloadFilename(longName);
  assert.ok(sanitized.length <= 120);
  assert.ok(sanitized.endsWith('.gz'));
});

test('checkFrameSeqStaleness rejects previous tab only within guard window and never deadlocks on viewport resize', () => {
  const history = new Map([
    [10, { seq: 10, tabId: 'tab-1', viewportGen: 1, width: 800, height: 600 }],
    [15, { seq: 15, tabId: 'tab-2', viewportGen: 2, width: 800, height: 600 }],
    [18, { seq: 18, tabId: 'tab-2', viewportGen: 3, width: 390, height: 844 }],
  ]);
  const latest = { seq: 18, tabId: 'tab-2', viewportGen: 3, width: 390, height: 844 };
  const now = 10_000;

  // Exact current tab + viewportGen match.
  const valid = checkFrameSeqStaleness({
    frameSeq: 18,
    activeTabId: 'tab-2',
    viewportGen: 3,
    currentEpochFirstSeq: 18,
    frameHistory: history,
    latestFrame: latest,
    lastTabSwitchAt: now - 200,
    now,
  });
  assert.equal(valid.frameMeta.seq, 18);
  assert.equal(valid.needsRefreshFrame, false);

  // Previous tab within 1500ms guard window -> 409.
  assert.throws(
    () =>
      checkFrameSeqStaleness({
        frameSeq: 10,
        activeTabId: 'tab-2',
        viewportGen: 3,
        currentEpochFirstSeq: 18,
        frameHistory: history,
        latestFrame: latest,
        lastTabSwitchAt: now - 500,
        now,
      }),
    (err) => err instanceof StaleInputError && err.statusCode === 409,
  );

  // Previous tab AFTER 1500ms guard window -> no deadlock, allow with refresh frame.
  const afterGuard = checkFrameSeqStaleness({
    frameSeq: 10,
    activeTabId: 'tab-2',
    viewportGen: 3,
    currentEpochFirstSeq: 18,
    frameHistory: history,
    latestFrame: latest,
    lastTabSwitchAt: now - 2_000,
    now,
  });
  assert.equal(afterGuard.frameMeta, latest);
  assert.equal(afterGuard.needsRefreshFrame, true);

  // Same tab with changed viewportGen -> never 409; maps safely and requests refresh frame.
  const afterResize = checkFrameSeqStaleness({
    frameSeq: 15,
    activeTabId: 'tab-2',
    viewportGen: 3,
    currentEpochFirstSeq: 18,
    frameHistory: history,
    latestFrame: latest,
    lastTabSwitchAt: now - 200,
    now,
  });
  assert.equal(afterResize.frameMeta, latest);
  assert.equal(afterResize.needsRefreshFrame, true);

  // Evicted seq older than currentEpochFirstSeq inside tab-switch guard -> 409.
  assert.throws(
    () =>
      checkFrameSeqStaleness({
        frameSeq: 3,
        activeTabId: 'tab-2',
        viewportGen: 3,
        currentEpochFirstSeq: 18,
        frameHistory: history,
        latestFrame: latest,
        lastTabSwitchAt: now - 300,
        now,
      }),
    (err) => err instanceof StaleInputError && err.statusCode === 409,
  );

  // Evicted seq outside tab-switch guard -> no deadlock.
  const evictedLater = checkFrameSeqStaleness({
    frameSeq: 3,
    activeTabId: 'tab-2',
    viewportGen: 3,
    currentEpochFirstSeq: 18,
    frameHistory: history,
    latestFrame: latest,
    lastTabSwitchAt: now - 5_000,
    now,
  });
  assert.equal(evictedLater.frameMeta, latest);
  assert.equal(evictedLater.needsRefreshFrame, true);

  // Missing frameSeq falls back to latestFrame without throwing.
  const missing = checkFrameSeqStaleness({
    frameSeq: null,
    activeTabId: 'tab-2',
    viewportGen: 3,
    currentEpochFirstSeq: 18,
    frameHistory: history,
    latestFrame: latest,
  });
  assert.equal(missing.frameMeta, latest);
  assert.equal(missing.needsRefreshFrame, false);
});

test('applyHostSurfaceResize returns changed: false when logical dimensions are unchanged', async () => {
  const manager = new BrowserManager({});
  manager.clientDpr = 2;
  let setViewportCalls = 0;
  let currentViewport = { width: 640, height: 400 };
  const fakeTab = {
    id: 'tab-1',
    viewport: { mode: 'custom', width: 640, height: 400 },
    page: {
      viewportSize: () => currentViewport,
      setViewportSize: async (next) => {
        setViewportCalls += 1;
        currentViewport = { ...next };
      },
      isClosed: () => false,
    },
  };
  manager.ensureActiveTab = async () => fakeTab;

  // 1280x800 @ DPR=2 -> 640x400 logical (same as current)
  const unchanged = await manager.applyHostSurfaceResize(1280, 800);
  assert.deepEqual(unchanged, { width: 640, height: 400, changed: false });
  assert.equal(setViewportCalls, 0);

  // 1600x900 @ DPR=2 -> 800x450 logical (changed)
  const changed = await manager.applyHostSurfaceResize(1600, 900);
  assert.deepEqual(changed, { width: 800, height: 450, changed: true });
  assert.equal(setViewportCalls, 1);
});

test('isSensitiveFieldMeta identifies passwords, OTPs, and card inputs', () => {
  assert.equal(isSensitiveFieldMeta({ tagName: 'INPUT', type: 'password' }), true);
  assert.equal(isSensitiveFieldMeta({ tagName: 'input', type: 'text', autocomplete: 'current-password' }), true);
  assert.equal(isSensitiveFieldMeta({ tagName: 'input', type: 'text', autocomplete: 'section-a new-password' }), true);
  assert.equal(isSensitiveFieldMeta({ tagName: 'input', type: 'tel', autocomplete: 'one-time-code' }), true);
  assert.equal(isSensitiveFieldMeta({ tagName: 'input', type: 'text', autocomplete: 'cc-number' }), true);
  assert.equal(isSensitiveFieldMeta({ tagName: 'input', type: 'text', autocomplete: 'cc-csc' }), true);

  assert.equal(isSensitiveFieldMeta({ tagName: 'INPUT', type: 'text', autocomplete: 'username' }), false);
  assert.equal(isSensitiveFieldMeta({ tagName: 'DIV', type: 'password' }), false);
});

test('DPR logical viewport calculation and frame-to-viewport coordinate mapping', () => {
  assert.equal(clampClientDpr(0), 1);
  assert.equal(clampClientDpr(2), 2);
  assert.equal(clampClientDpr(5), 3);

  // Mobile phone: 1170x2532 device pixels at DPR=3 -> 390x844 logical CSS viewport.
  assert.deepEqual(computeLogicalSurfaceSize(1170, 2532, 3), { width: 390, height: 844 });
  assert.deepEqual(normalizeSurfaceDimensions(3840, 2160), { width: 1920, height: 1080 });

  // Frame 780x1688 mapped to 390x844 CSS viewport.
  assert.deepEqual(
    mapFrameCoords(390, 844, { width: 780, height: 1688 }, { width: 390, height: 844 }),
    { x: 195, y: 422 },
  );
  // Clamping out-of-range coordinates.
  assert.deepEqual(
    mapFrameCoords(2000, -10, { width: 800, height: 600 }, { width: 800, height: 600 }),
    { x: 800, y: 0 },
  );
});

test('isScrollGesture distinguishes taps from drags with 6px threshold', () => {
  assert.equal(isScrollGesture(100, 100, 103, 104, 6), false); // dist = 5 <= 6
  assert.equal(isScrollGesture(100, 100, 106, 100, 6), false); // dist = 6 <= 6
  assert.equal(isScrollGesture(100, 100, 107, 100, 6), true);  // dist = 7 > 6
  assert.equal(isScrollGesture(100, 100, 100, 120, 6), true);
});

test('config parsing, binary resolution, and GPU backend detection', async () => {
  assert.equal(parseHeadlessMode('auto'), 'auto');
  assert.equal(parseHeadlessMode('true'), 'true');
  assert.equal(parseHeadlessMode('0'), 'false');
  assert.equal(parseGpuMode('on'), 'on');
  assert.equal(parseGpuMode('off'), 'off');
  assert.equal(parseGpuMode('anything'), 'auto');
  assert.deepEqual(parseExtraArgs(' --foo=1  --bar '), ['--foo=1', '--bar']);
  assert.equal(parseMaxTabs('50'), 50);
  assert.equal(parseMaxTabs('1'), 2);
  assert.equal(parseMaxTabs('999'), 100);

  const cfg = readChromeConfig({
    OPENCHAMBER_CHROME_BIN: '/custom/chrome',
    OPENCHAMBER_CHROME_HEADLESS: 'true',
    OPENCHAMBER_CHROME_GPU: 'off',
    OPENCHAMBER_CHROME_PROXY: 'http://127.0.0.1:7890',
    OPENCHAMBER_CHROME_ARGS: '--disable-gpu-vsync --mute-audio',
    OPENCHAMBER_CHROME_DEFAULT_URL: 'example.com',
    OPENCHAMBER_CHROME_MAX_TABS: '12',
  });
  assert.equal(cfg.binOverride, '/custom/chrome');
  assert.equal(cfg.headlessMode, 'true');
  assert.equal(cfg.gpuMode, 'off');
  assert.equal(cfg.proxy, 'http://127.0.0.1:7890');
  assert.deepEqual(cfg.extraArgs, ['--disable-gpu-vsync', '--mute-audio']);
  assert.equal(cfg.defaultUrl, 'https://example.com/');
  assert.equal(cfg.maxTabs, 12);

  // Binary auto-detection across platforms.
  const detectedLinux = await resolveChromeBinary({
    platform: 'linux',
    existsFn: async (p) => p === '/usr/bin/chromium',
  });
  assert.equal(detectedLinux, '/usr/bin/chromium');

  const detectedMac = await resolveChromeBinary({
    platform: 'darwin',
    existsFn: async (p) => p.includes('Google Chrome.app'),
  });
  assert.match(detectedMac, /Google Chrome\.app/);

  await assert.rejects(
    () => resolveChromeBinary({ platform: 'linux', existsFn: async () => false }),
    /No Chrome or Chromium binary found/,
  );

  // GPU backend detection.
  assert.deepEqual(
    await detectGpuBackend({
      gpuMode: 'auto',
      platform: 'linux',
      existsFn: async (p) => p === '/dev/dxg',
      readdirFn: async () => ['card0', 'renderD128'],
    }),
    { requested: true, backend: 'wsl-d3d12' },
  );

  assert.deepEqual(
    await detectGpuBackend({
      gpuMode: 'auto',
      platform: 'linux',
      existsFn: async () => false,
      readdirFn: async () => ['renderD128'],
    }),
    { requested: true, backend: 'linux-egl' },
  );

  assert.deepEqual(
    await detectGpuBackend({
      gpuMode: 'auto',
      platform: 'linux',
      existsFn: async () => false,
      readdirFn: async () => {
        throw new Error('ENOENT');
      },
    }),
    { requested: false, backend: 'software' },
  );

  assert.deepEqual(
    await detectGpuBackend({ gpuMode: 'off', platform: 'linux' }),
    { requested: false, backend: 'software' },
  );
});

test('install CLI argument parsing handles commands, flags, and errors', () => {
  assert.deepEqual(parseCliArgs([]), {
    command: 'install',
    check: false,
    json: false,
    switchProvider: true,
    installDeps: false,
    configDir: null,
    openchamberRoot: null,
    cdpUrl: null,
    viewerUrl: null,
    clearCdp: false,
    help: false,
  });

  assert.deepEqual(
    parseCliArgs([
      'uninstall',
      '--json',
      '--no-switch',
      '--install-deps',
      '--config-dir',
      '/tmp/oc-cfg',
      '--openchamber-root=/tmp/oc-web',
      '--cdp-url',
      'http://127.0.0.1:9222',
      '--viewer-url=https://browser.example.com',
      '--clear-cdp',
    ]),
    {
      command: 'uninstall',
      check: false,
      json: true,
      switchProvider: false,
      installDeps: true,
      configDir: '/tmp/oc-cfg',
      openchamberRoot: '/tmp/oc-web',
      cdpUrl: 'http://127.0.0.1:9222',
      viewerUrl: 'https://browser.example.com',
      clearCdp: true,
      help: false,
    },
  );

  assert.equal(parseCliArgs(['--check', '--json']).check, true);
  assert.equal(parseCliArgs(['-h']).help, true);
  assert.throws(() => parseCliArgs(['--unknown-flag']), /Unknown argument/);
  assert.throws(() => parseCliArgs(['--config-dir']), /Missing value/);
  assert.throws(() => parseCliArgs(['install', 'uninstall']), /Unexpected extra command/);
});

test('install config dir resolution and settings.json merge/restore preserve existing keys', () => {
  const fakeHome = path.join(os.tmpdir(), 'fake-home');
  assert.equal(
    resolveOpenChamberConfigDir({ OPENCHAMBER_CONFIG_DIR: '/tmp/custom-oc' }, 'linux', fakeHome),
    path.resolve('/tmp/custom-oc'),
  );
  assert.equal(
    resolveOpenChamberConfigDir({}, 'linux', fakeHome),
    path.join(fakeHome, '.config', 'openchamber'),
  );
  assert.equal(
    resolveOpenChamberConfigDir({}, 'darwin', fakeHome),
    path.join(fakeHome, '.config', 'openchamber'),
  );
  assert.equal(
    resolveOpenChamberConfigDir({ APPDATA: 'C:\\Users\\tester\\AppData\\Roaming' }, 'win32', 'C:\\Users\\tester'),
    path.join('C:\\Users\\tester\\AppData\\Roaming', 'openchamber'),
  );

  const original = JSON.stringify({ theme: 'dark', port: 3000, browserProvider: 'builtin' }, null, 2);
  const merged = mergeBrowserProviderSetting(original, 'chrome-provider');
  assert.equal(merged.changed, true);
  assert.equal(merged.previousProvider, 'builtin');
  const mergedObj = JSON.parse(merged.text);
  assert.equal(mergedObj.theme, 'dark');
  assert.equal(mergedObj.port, 3000);
  assert.equal(mergedObj.browserProvider, 'chrome-provider');

  const idempotent = mergeBrowserProviderSetting(merged.text, 'chrome-provider');
  assert.equal(idempotent.changed, false);

  const restored = restoreBrowserProviderSetting(merged.text, 'chrome-provider', 'builtin');
  assert.equal(restored.changed, true);
  assert.equal(JSON.parse(restored.text).browserProvider, 'builtin');
  assert.equal(JSON.parse(restored.text).theme, 'dark');

  // Unrelated provider must not be overwritten during uninstall.
  const other = JSON.stringify({ browserProvider: 'custom-other' });
  assert.equal(restoreBrowserProviderSetting(other, 'chrome-provider', 'builtin').changed, false);

  assert.throws(() => mergeBrowserProviderSetting('{ invalid json'), /Invalid JSON/);
});

test('buildInstallHints produces platform-specific guidance without running sudo', () => {
  const linuxHints = buildInstallHints('linux', { chrome: true, xvfb: true });
  assert.equal(linuxHints.length, 2);
  assert.match(linuxHints[0], /chromium|Google Chrome/i);
  assert.match(linuxHints[1], /xvfb/i);

  const macHints = buildInstallHints('darwin', { chrome: true, xvfb: true });
  assert.equal(macHints.length, 1);
  assert.match(macHints[0], /brew install --cask google-chrome/);

  const winHints = buildInstallHints('win32', { chrome: true, xvfb: false });
  assert.equal(winHints.length, 1);
  assert.match(winHints[0], /winget install Google\.Chrome/);
});

test('install CLI --check --json runs read-only and outputs structured JSON', () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-chrome-check-'));
  try {
    const result = spawnSync(
      process.execPath,
      [
        path.resolve('scripts/install.mjs'),
        '--check',
        '--json',
        '--config-dir',
        tmpConfigDir,
      ],
      { encoding: 'utf8' },
    );
    assert.ok(result.status === 0 || result.status === 1, `Unexpected exit code: ${result.status}`);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.command, 'check');
    assert.equal(parsed.configDir, tmpConfigDir);
    assert.equal(typeof parsed.ok, 'boolean');
    assert.equal(typeof parsed.nodeVersion, 'string');
    assert.ok(Array.isArray(parsed.nextSteps));
    // Read-only check must not create files in configDir.
    assert.deepEqual(fs.readdirSync(tmpConfigDir), []);
  } finally {
    fs.rmSync(tmpConfigDir, { recursive: true, force: true });
  }
});

test('config.json persistence, env priority, and URL sanitization work for CDP mode', () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-chrome-cfg-'));
  try {
    fs.writeFileSync(
      path.join(tmpDataDir, 'config.json'),
      JSON.stringify({
        cdpUrl: 'http://user:secret@127.0.0.1:9222/',
        viewerUrl: 'https://browser.example.com/desktop',
      }),
      'utf8',
    );

    const fromFile = readChromeConfig({}, { dataDir: tmpDataDir });
    assert.equal(fromFile.mode, 'cdp');
    assert.equal(fromFile.cdpUrl, 'http://user:secret@127.0.0.1:9222');
    assert.equal(fromFile.cdpTarget, '127.0.0.1:9222');
    assert.equal(fromFile.viewerUrl, 'https://browser.example.com/desktop');

    // Environment variables override config.json.
    const fromEnv = readChromeConfig(
      {
        OPENCHAMBER_CHROME_CDP_URL: 'ws://127.0.0.1:9333/devtools/browser/abc',
        OPENCHAMBER_CHROME_VIEWER_URL: 'https://override.example.com/',
      },
      { dataDir: tmpDataDir },
    );
    assert.equal(fromEnv.mode, 'cdp');
    assert.equal(fromEnv.cdpUrl, 'ws://127.0.0.1:9333/devtools/browser/abc');
    assert.equal(fromEnv.cdpTarget, '127.0.0.1:9333');
    assert.equal(fromEnv.viewerUrl, 'https://override.example.com/');

    assert.equal(sanitizeUrlForDisplay('http://alice:pass123@127.0.0.1:9222/'), 'http://127.0.0.1:9222');
    assert.equal(extractCdpTarget('http://alice:pass123@127.0.0.1:9222/'), '127.0.0.1:9222');
    assert.throws(() => normalizeCdpUrl('ftp://127.0.0.1:9222'), /Unsupported CDP URL protocol/);
    assert.throws(() => normalizeViewerUrl('javascript:alert(1)'), /Unsupported viewer URL protocol/);
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});

test('mergeProviderConfig updates cdpUrl/viewerUrl, preserves unknown keys, and supports --clear-cdp', () => {
  const initial = JSON.stringify({ customNote: 'keep-me' }, null, 2);
  const updated = mergeProviderConfig(initial, {
    cdpUrl: 'http://127.0.0.1:9222/',
    viewerUrl: 'https://browser.example.com/',
  });
  assert.equal(updated.changed, true);
  assert.deepEqual(JSON.parse(updated.text), {
    customNote: 'keep-me',
    cdpUrl: 'http://127.0.0.1:9222',
    viewerUrl: 'https://browser.example.com/',
  });

  const cleared = mergeProviderConfig(updated.text, { clearCdp: true });
  assert.equal(cleared.changed, true);
  assert.deepEqual(JSON.parse(cleared.text), {
    customNote: 'keep-me',
  });
});

test('zoom helpers normalize, step through presets, and apply inverse viewport scaling safely', () => {
  assert.equal(normalizeZoomPercent(undefined), 100);
  assert.equal(normalizeZoomPercent(10), 50);
  assert.equal(normalizeZoomPercent(250), 200);
  assert.equal(normalizeZoomPercent(124.6), 125);

  assert.equal(stepZoomPercent(100, 'in'), 110);
  assert.equal(stepZoomPercent(110, 'in'), 125);
  assert.equal(stepZoomPercent(200, 'in'), 200);
  assert.equal(stepZoomPercent(100, 'out'), 90);
  assert.equal(stepZoomPercent(50, 'out'), 50);
  assert.equal(stepZoomPercent(150, 'reset'), 100);

  // 100% keeps base size intact.
  assert.deepEqual(applyZoomToViewport({ width: 1280, height: 800 }, 100), { width: 1280, height: 800 });
  // Zooming out (75%) expands logical viewport so more content fits on screen.
  assert.deepEqual(applyZoomToViewport({ width: 1200, height: 750 }, 75), { width: 1600, height: 1000 });
  // Zooming in (125%) shrinks logical viewport so text and buttons appear larger.
  assert.deepEqual(applyZoomToViewport({ width: 1000, height: 800 }, 125), { width: 800, height: 640 });
  // Extreme zoom clamps cleanly to safe bounds (320..2560 x 320..2000).
  assert.deepEqual(applyZoomToViewport({ width: 1920, height: 1200 }, 50), { width: 2560, height: 2000 });
  assert.deepEqual(applyZoomToViewport({ width: 500, height: 500 }, 200), { width: 320, height: 320 });
});

test('computeScreencastBounds caps max edge preserving aspect ratio and mapFrameCoords stays exact', () => {
  assert.equal(QUALITY_PRESETS.smooth.jpegQuality, 52);
  assert.equal(QUALITY_PRESETS.smooth.maxEdge, 960);
  assert.equal(QUALITY_PRESETS.hd.jpegQuality, 82);
  assert.equal(QUALITY_PRESETS.hd.maxEdge, 1600);

  // Landscape 1280x800 downscaled for smooth (maxEdge=960) -> 960x600.
  const smoothLandscape = computeScreencastBounds(1280, 800, QUALITY_PRESETS.smooth.maxEdge);
  assert.deepEqual(smoothLandscape, { maxWidth: 960, maxHeight: 600 });

  // Portrait 720x1280 downscaled for smooth (maxEdge=960) -> 540x960.
  const smoothPortrait = computeScreencastBounds(720, 1280, QUALITY_PRESETS.smooth.maxEdge);
  assert.deepEqual(smoothPortrait, { maxWidth: 540, maxHeight: 960 });

  // Small viewport (800x600) is not upscaled.
  assert.deepEqual(computeScreencastBounds(800, 600, 960), { maxWidth: 800, maxHeight: 600 });

  // Clicking center & corner on a 960x600 downscaled frame maps accurately to 1280x800 logical CSS viewport.
  const frameSize = { width: smoothLandscape.maxWidth, height: smoothLandscape.maxHeight };
  const viewportSize = { width: 1280, height: 800 };
  assert.deepEqual(mapFrameCoords(480, 300, frameSize, viewportSize), { x: 640, y: 400 });
  assert.deepEqual(mapFrameCoords(240, 150, frameSize, viewportSize), { x: 320, y: 200 });
  assert.deepEqual(mapFrameCoords(960, 600, frameSize, viewportSize), { x: 1280, y: 800 });

  // Also verify zoomed logical viewport (1600x1000 at 75% zoom) downscaled to 960x600 frame.
  const zoomedViewport = applyZoomToViewport({ width: 1200, height: 750 }, 75);
  const zoomedBounds = computeScreencastBounds(zoomedViewport.width, zoomedViewport.height, 960);
  assert.deepEqual(zoomedBounds, { maxWidth: 960, maxHeight: 600 });
  assert.deepEqual(
    mapFrameCoords(480, 300, { width: zoomedBounds.maxWidth, height: zoomedBounds.maxHeight }, zoomedViewport),
    { x: 800, y: 500 },
  );
});
