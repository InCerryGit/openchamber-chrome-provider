import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  buildInstallHints,
  mergeBrowserProviderSetting,
  parseCliArgs,
  resolveOpenChamberConfigDir,
  restoreBrowserProviderSetting,
} from '../scripts/install.mjs';
import {
  detectGpuBackend,
  normalizeUserUrl,
  parseExtraArgs,
  parseGpuMode,
  parseHeadlessMode,
  parseMaxTabs,
  readChromeConfig,
  resolveChromeBinary,
  sanitizeDownloadFilename,
} from '../src/service/config.js';
import {
  clampClientDpr,
  computeLogicalSurfaceSize,
  normalizeSurfaceDimensions,
} from '../src/service/browser-manager.js';
import {
  StaleInputError,
  checkFrameSeqStaleness,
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

test('checkFrameSeqStaleness rejects previous tab/viewport frames with 409 and accepts current epoch', () => {
  const history = new Map([
    [10, { seq: 10, tabId: 'tab-1', viewportGen: 1, width: 800, height: 600 }],
    [15, { seq: 15, tabId: 'tab-2', viewportGen: 2, width: 800, height: 600 }],
    [18, { seq: 18, tabId: 'tab-2', viewportGen: 3, width: 390, height: 844 }],
  ]);

  const valid = checkFrameSeqStaleness({
    frameSeq: 18,
    activeTabId: 'tab-2',
    viewportGen: 3,
    currentEpochFirstSeq: 18,
    frameHistory: history,
  });
  assert.equal(valid.seq, 18);

  assert.throws(
    () =>
      checkFrameSeqStaleness({
        frameSeq: 10,
        activeTabId: 'tab-2',
        viewportGen: 3,
        currentEpochFirstSeq: 18,
        frameHistory: history,
      }),
    (err) => err instanceof StaleInputError && err.statusCode === 409,
  );

  assert.throws(
    () =>
      checkFrameSeqStaleness({
        frameSeq: 15,
        activeTabId: 'tab-2',
        viewportGen: 3,
        currentEpochFirstSeq: 18,
        frameHistory: history,
      }),
    (err) => err instanceof StaleInputError && err.statusCode === 409,
  );

  // Evicted seq older than currentEpochFirstSeq must be rejected.
  assert.throws(
    () =>
      checkFrameSeqStaleness({
        frameSeq: 3,
        activeTabId: 'tab-2',
        viewportGen: 3,
        currentEpochFirstSeq: 18,
        frameHistory: history,
      }),
    (err) => err instanceof StaleInputError && err.statusCode === 409,
  );

  // Missing frameSeq falls back to latestFrame without throwing.
  const latest = { seq: 18, tabId: 'tab-2', viewportGen: 3, width: 390, height: 844 };
  assert.equal(
    checkFrameSeqStaleness({
      frameSeq: null,
      activeTabId: 'tab-2',
      viewportGen: 3,
      currentEpochFirstSeq: 18,
      frameHistory: history,
      latestFrame: latest,
    }),
    latest,
  );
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
    ]),
    {
      command: 'uninstall',
      check: false,
      json: true,
      switchProvider: false,
      installDeps: true,
      configDir: '/tmp/oc-cfg',
      openchamberRoot: '/tmp/oc-web',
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
