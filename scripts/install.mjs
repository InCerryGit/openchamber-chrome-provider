#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  detectGpuBackend,
  extractCdpTarget,
  normalizeCdpUrl,
  normalizeViewerUrl,
  readChromeConfig,
  resolveChromeBinary,
} from '../src/service/config.js';

export const GUEST_ID = 'chrome-provider';
const MIN_NODE_MAJOR = 20;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..');

export function parseCliArgs(argv) {
  const options = {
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
  };

  let commandSet = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === 'install' || arg === 'uninstall') {
      if (commandSet) {
        throw new Error(`Unexpected extra command: ${arg}`);
      }
      options.command = arg;
      commandSet = true;
      continue;
    }

    if (arg === '--check') {
      options.check = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--no-switch') {
      options.switchProvider = false;
    } else if (arg === '--install-deps') {
      options.installDeps = true;
    } else if (arg === '--clear-cdp') {
      options.clearCdp = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--config-dir') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('Missing value for --config-dir');
      }
      options.configDir = value;
      i += 1;
    } else if (arg.startsWith('--config-dir=')) {
      const value = arg.slice('--config-dir='.length);
      if (!value) {
        throw new Error('Missing value for --config-dir');
      }
      options.configDir = value;
    } else if (arg === '--openchamber-root') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('Missing value for --openchamber-root');
      }
      options.openchamberRoot = value;
      i += 1;
    } else if (arg.startsWith('--openchamber-root=')) {
      const value = arg.slice('--openchamber-root='.length);
      if (!value) {
        throw new Error('Missing value for --openchamber-root');
      }
      options.openchamberRoot = value;
    } else if (arg === '--cdp-url') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('Missing value for --cdp-url');
      }
      options.cdpUrl = value;
      i += 1;
    } else if (arg.startsWith('--cdp-url=')) {
      const value = arg.slice('--cdp-url='.length);
      if (!value) {
        throw new Error('Missing value for --cdp-url');
      }
      options.cdpUrl = value;
    } else if (arg === '--viewer-url') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('Missing value for --viewer-url');
      }
      options.viewerUrl = value;
      i += 1;
    } else if (arg.startsWith('--viewer-url=')) {
      const value = arg.slice('--viewer-url='.length);
      if (!value) {
        throw new Error('Missing value for --viewer-url');
      }
      options.viewerUrl = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}

export function resolveGuestDataDir(configDir) {
  return path.join(configDir, 'guest-data', GUEST_ID);
}

export function mergeProviderConfig(existingJsonText, { cdpUrl = null, viewerUrl = null, clearCdp = false } = {}) {
  const trimmed = String(existingJsonText ?? '').trim();
  let parsed = {};
  if (trimmed) {
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      throw new Error(`Invalid JSON in config.json: ${error.message}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected config.json root to be a JSON object');
    }
  }

  const next = { ...parsed };
  if (clearCdp) {
    delete next.cdpUrl;
    delete next.viewerUrl;
  }
  if (cdpUrl !== null) {
    const normalized = normalizeCdpUrl(cdpUrl);
    if (normalized) {
      next.cdpUrl = normalized;
    } else {
      delete next.cdpUrl;
    }
  }
  if (viewerUrl !== null) {
    const normalized = normalizeViewerUrl(viewerUrl);
    if (normalized) {
      next.viewerUrl = normalized;
    } else {
      delete next.viewerUrl;
    }
  }

  const text = `${JSON.stringify(next, null, 2)}\n`;
  const changed = trimmed !== text.trim();
  return { text, changed, config: next };
}

export function resolveOpenChamberConfigDir(
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
) {
  const override = String(env?.OPENCHAMBER_CONFIG_DIR || '').trim();
  if (override) {
    return path.resolve(override);
  }
  if (platform === 'win32') {
    const appData = String(env?.APPDATA || '').trim() || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'openchamber');
  }
  return path.join(homeDir, '.config', 'openchamber');
}

export function mergeBrowserProviderSetting(existingJsonText, providerId = GUEST_ID) {
  const trimmed = String(existingJsonText ?? '').trim();
  let parsed = {};
  if (trimmed) {
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      throw new Error(`Invalid JSON in settings.json: ${error.message}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected settings.json root to be a JSON object');
    }
  }

  const previousProvider = typeof parsed.browserProvider === 'string' ? parsed.browserProvider : null;
  const changed = previousProvider !== providerId;
  const next = { ...parsed, browserProvider: providerId };
  return {
    text: `${JSON.stringify(next, null, 2)}\n`,
    changed,
    previousProvider,
  };
}

export function restoreBrowserProviderSetting(
  existingJsonText,
  providerId = GUEST_ID,
  fallbackProvider = 'builtin',
) {
  const trimmed = String(existingJsonText ?? '').trim();
  if (!trimmed) {
    return { text: '', changed: false, previousProvider: null };
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    throw new Error(`Invalid JSON in settings.json: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected settings.json root to be a JSON object');
  }

  const previousProvider = typeof parsed.browserProvider === 'string' ? parsed.browserProvider : null;
  if (previousProvider !== providerId) {
    return {
      text: `${JSON.stringify(parsed, null, 2)}\n`,
      changed: false,
      previousProvider,
    };
  }

  const next = { ...parsed, browserProvider: fallbackProvider };
  return {
    text: `${JSON.stringify(next, null, 2)}\n`,
    changed: true,
    previousProvider,
  };
}

export function buildInstallHints(
  platform = process.platform,
  missing = { chrome: false, xvfb: false },
) {
  const hints = [];
  if (missing?.chrome) {
    if (platform === 'darwin') {
      hints.push('Install Google Chrome: brew install --cask google-chrome');
    } else if (platform === 'win32') {
      hints.push('Install Google Chrome: winget install Google.Chrome');
    } else {
      hints.push(
        'Install Google Chrome or Chromium on Linux: e.g. Debian/Ubuntu `sudo apt-get update && sudo apt-get install -y chromium` or download Google Chrome from https://www.google.com/chrome/ (or set OPENCHAMBER_CHROME_BIN).',
      );
    }
  }

  if (missing?.xvfb && platform === 'linux') {
    hints.push(
      'Optional (recommended on Linux/WSL2 for headed Chrome): install Xvfb via `sudo apt-get install -y xvfb` (Debian/Ubuntu) or `sudo dnf install -y xorg-x11-server-Xvfb` (Fedora/RHEL). Without Xvfb, headless mode will be used automatically.',
    );
  }

  return hints;
}

function findCommand(name, platform = process.platform) {
  const probe = platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(probe, [name], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout) {
    return null;
  }
  const firstLine = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine || null;
}

function hasOpenChamberGuestApi(candidateRoot) {
  if (!candidateRoot) return false;
  return fs.existsSync(path.join(candidateRoot, 'build', 'server', 'lib', 'guests', 'install.js'));
}

function findAncestorOpenChamberRoot(startPath) {
  let current = path.resolve(startPath);
  for (let depth = 0; depth < 8; depth += 1) {
    if (hasOpenChamberGuestApi(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

export function detectOpenChamberRoot(options = {}, env = process.env, platform = process.platform) {
  const candidates = [];

  if (options.openchamberRoot) {
    candidates.push(path.resolve(options.openchamberRoot));
  }
  if (env.OPENCHAMBER_WEB_ROOT) {
    candidates.push(path.resolve(env.OPENCHAMBER_WEB_ROOT));
  }

  for (const candidate of candidates) {
    if (hasOpenChamberGuestApi(candidate)) {
      return candidate;
    }
  }

  const npmRoot = spawnSync('npm', ['root', '-g'], {
    encoding: 'utf8',
    shell: platform === 'win32',
  });
  if (npmRoot.status === 0 && npmRoot.stdout) {
    const globalRoot = npmRoot.stdout.trim();
    const pkgDir = path.join(globalRoot, '@openchamber', 'web');
    if (hasOpenChamberGuestApi(pkgDir)) {
      return pkgDir;
    }
  }

  const openchamberBin = findCommand('openchamber', platform);
  if (openchamberBin) {
    try {
      const realBin = fs.realpathSync(openchamberBin);
      const fromBin = findAncestorOpenChamberRoot(path.dirname(realBin));
      if (fromBin) {
        return fromBin;
      }
    } catch {
      // Ignore broken symlink
    }
  }

  return null;
}

async function probeCdpEndpoint(cdpUrl) {
  if (!cdpUrl) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(cdpUrl);
  } catch (error) {
    return { reachable: false, error: error.message };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { reachable: null, note: 'WebSocket CDP endpoint not probed via HTTP.' };
  }

  const versionUrl = `${cdpUrl.replace(/\/+$/, '')}/json/version`;
  try {
    const res = await fetch(versionUrl, { signal: AbortSignal.timeout(4_000) });
    if (!res.ok) {
      return { reachable: false, status: res.status, error: `HTTP ${res.status}` };
    }
    const data = await res.json();
    return {
      reachable: true,
      browser: typeof data?.Browser === 'string' ? data.Browser : null,
      protocolVersion: typeof data?.['Protocol-Version'] === 'string' ? data['Protocol-Version'] : null,
    };
  } catch (error) {
    return {
      reachable: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function inspectEnvironment({ repoRoot = REPO_ROOT, options = {}, env = process.env } = {}) {
  const nodeVersion = process.versions.node;
  const nodeMajor = Number.parseInt(nodeVersion.split('.')[0], 10);
  const nodeOk = Number.isFinite(nodeMajor) && nodeMajor >= MIN_NODE_MAJOR;

  const configDir = options.configDir
    ? path.resolve(options.configDir)
    : resolveOpenChamberConfigDir(env, process.platform, os.homedir());
  const guestDataDir = resolveGuestDataDir(configDir);
  const providerConfigPath = path.join(guestDataDir, 'config.json');
  const chromeConfig = readChromeConfig(env, { dataDir: guestDataDir });

  // Preview effective CDP / viewer URL if CLI flags are passed.
  let effectiveCdpUrl = chromeConfig.cdpUrl;
  let effectiveViewerUrl = chromeConfig.viewerUrl;
  if (options.clearCdp) {
    effectiveCdpUrl = '';
    effectiveViewerUrl = null;
  }
  if (options.cdpUrl !== null && options.cdpUrl !== undefined) {
    effectiveCdpUrl = normalizeCdpUrl(options.cdpUrl);
  }
  if (options.viewerUrl !== null && options.viewerUrl !== undefined) {
    effectiveViewerUrl = normalizeViewerUrl(options.viewerUrl) || null;
  }
  const mode = effectiveCdpUrl ? 'cdp' : 'local';
  const cdpTarget = effectiveCdpUrl ? extractCdpTarget(effectiveCdpUrl) : null;
  const cdpProbe = effectiveCdpUrl ? await probeCdpEndpoint(effectiveCdpUrl) : null;

  let chromeBinary = null;
  let chromeError = null;
  try {
    chromeBinary = await resolveChromeBinary({
      binOverride: chromeConfig.binOverride,
      platform: process.platform,
    });
  } catch (error) {
    chromeError = error.message;
  }

  const xvfbPath = process.platform === 'linux' ? findCommand('Xvfb', process.platform) : null;
  const dockerPath = findCommand('docker', process.platform);
  const gpuInfo = await detectGpuBackend({
    gpuMode: chromeConfig.gpuMode,
    platform: process.platform,
  });
  const gpuBackend = mode === 'cdp' ? 'external-cdp' : gpuInfo.backend;

  const serviceBuilt = fs.existsSync(path.join(repoRoot, 'service', 'main.js'));
  const panelBuilt = fs.existsSync(path.join(repoRoot, 'panel', 'main.js'));
  const playwrightInstalled = fs.existsSync(
    path.join(repoRoot, 'node_modules', 'playwright-core', 'package.json'),
  );

  const openchamberRoot = detectOpenChamberRoot(options, env, process.platform);

  const hints = mode === 'local'
    ? buildInstallHints(process.platform, {
      chrome: !chromeBinary,
      xvfb: process.platform === 'linux' && !xvfbPath,
    })
    : [];

  if (mode === 'cdp' && cdpProbe && cdpProbe.reachable === false) {
    hints.push(
      `CDP endpoint (${cdpTarget || effectiveCdpUrl}) is not reachable: ${cdpProbe.error}. Make sure your external/Docker Chrome is running.`,
    );
  }

  if (!playwrightInstalled) {
    hints.push(
      `Install runtime dependencies: run \`npm install --omit=dev\` inside ${repoRoot} (or pass --install-deps).`,
    );
  }
  if (!serviceBuilt || !panelBuilt) {
    hints.push(`Build extension bundles: run \`npm install && npm run build\` inside ${repoRoot}.`);
  }

  return {
    nodeVersion,
    nodeOk,
    platform: process.platform,
    extensionPath: repoRoot,
    configDir,
    providerConfigPath,
    providerConfigExists: fs.existsSync(providerConfigPath),
    mode,
    cdpTarget,
    viewerUrl: effectiveViewerUrl,
    cdpProbe,
    openchamberRoot,
    chromeBinary,
    chromeError,
    xvfbPath,
    dockerPath,
    gpuBackend,
    serviceBuilt,
    panelBuilt,
    playwrightInstalled,
    hints,
  };
}

function printHelp() {
  const text = `Usage: openchamber-chrome-provider [install|uninstall] [options]

Commands:
  install                  Register extension, grant 'service' capability, and switch browserProvider (default)
  uninstall                Unregister extension and restore browserProvider to 'builtin' (preserves chrome-profile/)

Options:
  --check                  Read-only environment & dependency check (modifies nothing)
  --json                   Output machine-readable JSON
  --no-switch              Do not modify settings.json browserProvider
  --install-deps           Automatically run \`npm install --omit=dev\` if playwright-core is missing
  --cdp-url <url>          Connect to an external Chrome CDP endpoint (persisted in guest-data/chrome-provider/config.json)
  --viewer-url <url>       Optional full Chrome viewer URL (e.g. Selkies HTTPS URL) shown in the toolbar
  --clear-cdp              Remove cdpUrl and viewerUrl from config.json and switch back to local mode
  --config-dir <dir>       Override OpenChamber config directory (default: $OPENCHAMBER_CONFIG_DIR or ~/.config/openchamber)
  --openchamber-root <dir> Override @openchamber/web installation root
  -h, --help               Show this help message
`;
  process.stdout.write(text);
}

function formatHumanReport(report) {
  const lines = [];
  lines.push(`[openchamber-chrome-provider] ${report.command} (${report.ok ? 'OK' : 'FAILED'})`);
  lines.push(`  Extension path:   ${report.extensionPath}`);
  lines.push(`  Config dir:       ${report.configDir}`);
  lines.push(`  Node.js:          v${report.nodeVersion}`);
  if ('mode' in report) {
    lines.push(`  Browser mode:     ${report.mode}${report.cdpTarget ? ` (${report.cdpTarget})` : ''}`);
  }
  if (report.viewerUrl) {
    lines.push(`  Viewer URL:       ${report.viewerUrl}`);
  }
  if (report.cdpProbe) {
    const status = report.cdpProbe.reachable === true
      ? `reachable (${report.cdpProbe.browser || 'Chrome'})`
      : report.cdpProbe.reachable === false
        ? `unreachable (${report.cdpProbe.error})`
        : report.cdpProbe.note;
    lines.push(`  CDP probe:        ${status}`);
  }
  if ('chromeBinary' in report && report.mode !== 'cdp') {
    lines.push(`  Chrome binary:    ${report.chromeBinary || 'NOT FOUND'}`);
  }
  if ('gpuBackend' in report && report.gpuBackend) {
    lines.push(`  GPU backend:      ${report.gpuBackend}`);
  }
  if (report.platform === 'linux' && 'xvfbPath' in report && report.mode !== 'cdp') {
    lines.push(`  Xvfb:             ${report.xvfbPath || 'not installed (will use headless)'}`);
  }
  if ('dockerPath' in report) {
    lines.push(`  Docker CLI:       ${report.dockerPath || 'not installed'}`);
  }
  if ('openchamberRoot' in report) {
    lines.push(`  OpenChamber root: ${report.openchamberRoot || 'not auto-detected'}`);
  }
  if ('registered' in report) {
    lines.push(`  Registered:       ${report.registered ? 'yes' : 'no'}`);
  }
  if ('switchedProvider' in report) {
    lines.push(`  Provider active:  ${report.switchedProvider ? 'chrome-provider' : 'unchanged'}`);
  }
  if (report.error) {
    lines.push(`  Error:            ${report.error}`);
  }
  if (Array.isArray(report.warnings) && report.warnings.length > 0) {
    lines.push('  Warnings:');
    for (const warning of report.warnings) {
      lines.push(`    - ${warning}`);
    }
  }
  if (Array.isArray(report.nextSteps) && report.nextSteps.length > 0) {
    lines.push('  Next steps:');
    for (const step of report.nextSteps) {
      lines.push(`    - ${step}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

async function registerWithOpenChamber(openchamberRoot, repoRoot, persistPath) {
  const installModUrl = pathToFileURL(
    path.join(openchamberRoot, 'build', 'server', 'lib', 'guests', 'install.js'),
  ).href;
  const { installGuestFromPath } = await import(installModUrl);

  let openchamberVersion;
  try {
    const ocPkg = JSON.parse(fs.readFileSync(path.join(openchamberRoot, 'package.json'), 'utf8'));
    if (typeof ocPkg?.version === 'string' && ocPkg.version.trim()) {
      openchamberVersion = ocPkg.version.trim();
    }
  } catch {
    // Proceed without version if package.json cannot be read
  }

  const installResult = await installGuestFromPath(repoRoot, persistPath, {
    openchamberVersion,
    replace: true,
  });
  if (!installResult || !installResult.ok) {
    const code = installResult?.code || 'unknown-error';
    const detail = installResult?.reason ? ` (${installResult.reason})` : '';
    throw new Error(`OpenChamber installGuestFromPath failed: ${code}${detail}`);
  }

  const guestId = installResult.guest?.id || GUEST_ID;
  const approvalPath = path.join(
    openchamberRoot,
    'build',
    'server',
    'lib',
    'guests',
    'capability-approval.js',
  );

  if (fs.existsSync(approvalPath)) {
    const approvalMod = await import(pathToFileURL(approvalPath).href);
    const grantResult = await approvalMod.recordGuestCapabilityGrants(persistPath, guestId, ['service']);
    if (!grantResult?.ok) {
      throw new Error(
        `OpenChamber capability approval failed: ${grantResult?.body?.error || 'unknown-error'}`,
      );
    }
  } else {
    const persistModUrl = pathToFileURL(
      path.join(openchamberRoot, 'build', 'server', 'lib', 'guests', 'persist.js'),
    ).href;
    const { setCapabilityGrants } = await import(persistModUrl);
    await setCapabilityGrants(guestId, persistPath, ['service'], null, repoRoot);
  }

  return { guestId, replaced: Boolean(installResult.replaced) };
}

async function unregisterFromOpenChamber(openchamberRoot, persistPath) {
  const installModUrl = pathToFileURL(
    path.join(openchamberRoot, 'build', 'server', 'lib', 'guests', 'install.js'),
  ).href;
  const { uninstallGuest } = await import(installModUrl);
  return uninstallGuest(GUEST_ID, persistPath);
}

async function runInstall(options) {
  let info = await inspectEnvironment({ options });
  const warnings = [];
  const nextSteps = [];

  if (options.check) {
    const browserReady = info.mode === 'cdp'
      ? info.cdpProbe?.reachable !== false
      : Boolean(info.chromeBinary);
    const ready = info.nodeOk && browserReady && info.serviceBuilt && info.panelBuilt && info.playwrightInstalled;
    const checkWarnings = [];
    if (info.mode === 'local' && info.chromeError) {
      checkWarnings.push(info.chromeError);
    }
    if (info.mode === 'cdp' && info.cdpProbe?.reachable === false) {
      checkWarnings.push(`CDP endpoint unreachable: ${info.cdpProbe.error}`);
    }
    return {
      ok: ready,
      command: 'check',
      ...info,
      warnings: checkWarnings,
      nextSteps: info.hints,
    };
  }

  if (!info.nodeOk) {
    return {
      ok: false,
      command: 'install',
      ...info,
      registered: false,
      switchedProvider: false,
      error: `Node.js >= ${MIN_NODE_MAJOR} is required (current: v${info.nodeVersion}).`,
      nextSteps: [`Upgrade Node.js to >= ${MIN_NODE_MAJOR} and re-run this installer.`],
    };
  }

  if (!info.playwrightInstalled && options.installDeps) {
    const installRun = spawnSync('npm', ['install', '--omit=dev'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    if (installRun.status !== 0) {
      return {
        ok: false,
        command: 'install',
        ...info,
        registered: false,
        switchedProvider: false,
        error: `npm install --omit=dev failed (exit ${installRun.status}): ${(installRun.stderr || installRun.stdout || '').trim()}`,
        nextSteps: [`Run \`npm install --omit=dev\` manually in ${REPO_ROOT}.`],
      };
    }
    info = await inspectEnvironment({ options });
  }

  if (!info.playwrightInstalled) {
    return {
      ok: false,
      command: 'install',
      ...info,
      registered: false,
      switchedProvider: false,
      error: 'Missing runtime dependency `playwright-core`.',
      nextSteps: [
        `Run \`npm install --omit=dev\` inside ${REPO_ROOT}, or re-run with \`--install-deps\`.`,
      ],
    };
  }

  if (!info.serviceBuilt || !info.panelBuilt) {
    return {
      ok: false,
      command: 'install',
      ...info,
      registered: false,
      switchedProvider: false,
      error: 'Extension bundles (service/main.js or panel/main.js) are missing.',
      nextSteps: [`Run \`npm install && npm run build\` inside ${REPO_ROOT}.`],
    };
  }

  if (info.mode === 'local' && !info.chromeBinary) {
    return {
      ok: false,
      command: 'install',
      ...info,
      registered: false,
      switchedProvider: false,
      error: info.chromeError || 'No Chrome/Chromium binary found.',
      nextSteps: info.hints,
    };
  }

  if (info.mode === 'local' && info.platform === 'linux' && !info.xvfbPath) {
    warnings.push('Xvfb not found; Chrome will run in headless mode unless Xvfb is installed.');
    nextSteps.push(...buildInstallHints('linux', { chrome: false, xvfb: true }));
  }

  if (info.mode === 'cdp' && info.cdpProbe?.reachable === false) {
    warnings.push(
      `CDP endpoint (${info.cdpTarget}) is currently unreachable (${info.cdpProbe.error}); configuration will still be saved.`,
    );
  }

  fs.mkdirSync(info.configDir, { recursive: true });

  let configUpdated = false;
  if (options.cdpUrl !== null || options.viewerUrl !== null || options.clearCdp) {
    const guestDataDir = resolveGuestDataDir(info.configDir);
    fs.mkdirSync(guestDataDir, { recursive: true });
    const existingCfg = fs.existsSync(info.providerConfigPath)
      ? fs.readFileSync(info.providerConfigPath, 'utf8')
      : '';
    const mergedCfg = mergeProviderConfig(existingCfg, {
      cdpUrl: options.cdpUrl,
      viewerUrl: options.viewerUrl,
      clearCdp: options.clearCdp,
    });
    fs.writeFileSync(info.providerConfigPath, mergedCfg.text, 'utf8');
    configUpdated = true;
  }

  const persistPath = path.join(info.configDir, 'extensions.json');

  let registered = false;
  if (info.openchamberRoot) {
    await registerWithOpenChamber(info.openchamberRoot, REPO_ROOT, persistPath);
    registered = true;
  } else {
    warnings.push(
      'Could not auto-detect @openchamber/web installation; skipped automatic extension registration.',
    );
    nextSteps.push(
      `Open OpenChamber -> Settings -> Extensions, add local path "${REPO_ROOT}", and approve the 'service' capability (or re-run with --openchamber-root <path>).`,
    );
  }

  let switchedProvider = false;
  const settingsPath = path.join(info.configDir, 'settings.json');
  if (options.switchProvider) {
    const existing = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : '';
    const merged = mergeBrowserProviderSetting(existing, GUEST_ID);
    fs.writeFileSync(settingsPath, merged.text, 'utf8');
    switchedProvider = true;
  }

  nextSteps.push(
    'Reload OpenChamber (or restart the OpenChamber server if needed) so the Chrome panel and browserProvider setting take effect.',
  );

  return {
    ok: true,
    command: 'install',
    extensionPath: info.extensionPath,
    configDir: info.configDir,
    providerConfigPath: info.providerConfigPath,
    configUpdated,
    mode: info.mode,
    cdpTarget: info.cdpTarget,
    viewerUrl: info.viewerUrl,
    cdpProbe: info.cdpProbe,
    nodeVersion: info.nodeVersion,
    platform: info.platform,
    chromeBinary: info.chromeBinary,
    gpuBackend: info.gpuBackend,
    xvfbPath: info.xvfbPath,
    dockerPath: info.dockerPath,
    openchamberRoot: info.openchamberRoot,
    registered,
    switchedProvider,
    warnings,
    nextSteps,
  };
}

async function runUninstall(options) {
  const configDir = options.configDir
    ? path.resolve(options.configDir)
    : resolveOpenChamberConfigDir(process.env, process.platform, os.homedir());
  const openchamberRoot = detectOpenChamberRoot(options, process.env, process.platform);
  const persistPath = path.join(configDir, 'extensions.json');
  const settingsPath = path.join(configDir, 'settings.json');

  const warnings = [];
  const nextSteps = [];
  let unregistered = false;

  if (openchamberRoot && fs.existsSync(persistPath)) {
    await unregisterFromOpenChamber(openchamberRoot, persistPath);
    unregistered = true;
  } else if (!openchamberRoot) {
    warnings.push(
      'Could not auto-detect @openchamber/web installation; remove chrome-provider from OpenChamber -> Settings -> Extensions if still listed.',
    );
  }

  let restoredProvider = false;
  if (fs.existsSync(settingsPath)) {
    const existing = fs.readFileSync(settingsPath, 'utf8');
    const restored = restoreBrowserProviderSetting(existing, GUEST_ID, 'builtin');
    if (restored.changed) {
      fs.writeFileSync(settingsPath, restored.text, 'utf8');
      restoredProvider = true;
    }
  }

  nextSteps.push(
    'Your persisted Chrome profile (chrome-profile/) was preserved. Reload OpenChamber to apply changes.',
  );

  return {
    ok: true,
    command: 'uninstall',
    extensionPath: REPO_ROOT,
    configDir,
    nodeVersion: process.versions.node,
    platform: process.platform,
    openchamberRoot,
    unregistered,
    restoredProvider,
    warnings,
    nextSteps,
  };
}

export async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseCliArgs(argv);
  } catch (error) {
    if (argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: error.message }, null, 2)}\n`);
    } else {
      process.stderr.write(`Error: ${error.message}\nRun with --help for usage.\n`);
    }
    return 2;
  }

  if (options.help) {
    printHelp();
    return 0;
  }

  try {
    const report = options.command === 'uninstall'
      ? await runUninstall(options)
      : await runInstall(options);

    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(formatHumanReport(report));
    }
    return report.ok ? 0 : 1;
  } catch (error) {
    const report = {
      ok: false,
      command: options.command,
      extensionPath: REPO_ROOT,
      error: error.message,
    };
    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stderr.write(`Error: ${error.message}\n`);
    }
    return 1;
  }
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
}

if (isDirectExecution()) {
  const exitCode = await main();
  process.exit(exitCode);
}
