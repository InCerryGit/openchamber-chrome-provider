#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { detectGpuBackend, readChromeConfig, resolveChromeBinary } from '../src/service/config.js';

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
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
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

async function inspectEnvironment({ repoRoot = REPO_ROOT, options = {}, env = process.env } = {}) {
  const nodeVersion = process.versions.node;
  const nodeMajor = Number.parseInt(nodeVersion.split('.')[0], 10);
  const nodeOk = Number.isFinite(nodeMajor) && nodeMajor >= MIN_NODE_MAJOR;
  const chromeConfig = readChromeConfig(env);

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
  const gpuInfo = await detectGpuBackend({
    gpuMode: chromeConfig.gpuMode,
    platform: process.platform,
  });
  const gpuBackend = gpuInfo.backend;

  const serviceBuilt = fs.existsSync(path.join(repoRoot, 'service', 'main.js'));
  const panelBuilt = fs.existsSync(path.join(repoRoot, 'panel', 'main.js'));
  const playwrightInstalled = fs.existsSync(
    path.join(repoRoot, 'node_modules', 'playwright-core', 'package.json'),
  );

  const configDir = options.configDir
    ? path.resolve(options.configDir)
    : resolveOpenChamberConfigDir(env, process.platform, os.homedir());
  const openchamberRoot = detectOpenChamberRoot(options, env, process.platform);

  const hints = buildInstallHints(process.platform, {
    chrome: !chromeBinary,
    xvfb: process.platform === 'linux' && !xvfbPath,
  });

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
    openchamberRoot,
    chromeBinary,
    chromeError,
    xvfbPath,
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
  if ('chromeBinary' in report) {
    lines.push(`  Chrome binary:    ${report.chromeBinary || 'NOT FOUND'}`);
  }
  if ('gpuBackend' in report && report.gpuBackend) {
    lines.push(`  GPU backend:      ${report.gpuBackend}`);
  }
  if (report.platform === 'linux' && 'xvfbPath' in report) {
    lines.push(`  Xvfb:             ${report.xvfbPath || 'not installed (will use headless)'}`);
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
    const ready = info.nodeOk && Boolean(info.chromeBinary) && info.serviceBuilt && info.panelBuilt && info.playwrightInstalled;
    return {
      ok: ready,
      command: 'check',
      ...info,
      warnings: info.chromeError ? [info.chromeError] : [],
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

  if (!info.chromeBinary) {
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

  if (info.platform === 'linux' && !info.xvfbPath) {
    warnings.push('Xvfb not found; Chrome will run in headless mode unless Xvfb is installed.');
    nextSteps.push(...buildInstallHints('linux', { chrome: false, xvfb: true }));
  }

  fs.mkdirSync(info.configDir, { recursive: true });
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
    nodeVersion: info.nodeVersion,
    platform: info.platform,
    chromeBinary: info.chromeBinary,
    gpuBackend: info.gpuBackend,
    xvfbPath: info.xvfbPath,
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
