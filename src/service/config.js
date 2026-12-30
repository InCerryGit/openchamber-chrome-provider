import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_MAX_TABS = 20;
export const MIN_MAX_TABS = 2;
export const MAX_MAX_TABS = 100;

export const DEFAULT_XVFB_PATH = '/usr/bin/Xvfb';
export const FALLBACK_PROFILE_DIR = path.join(os.homedir(), '.config', 'openchamber', 'chrome-provider-profile');

const LINUX_CHROME_CANDIDATES = [
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
];

const MACOS_CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

const WINDOWS_CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

export function getChromeCandidates(platform = process.platform) {
  if (platform === 'darwin') {
    return MACOS_CHROME_CANDIDATES;
  }
  if (platform === 'win32') {
    return WINDOWS_CHROME_CANDIDATES;
  }
  return LINUX_CHROME_CANDIDATES;
}

export async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function parseHeadlessMode(raw) {
  const value = String(raw ?? 'auto').trim().toLowerCase();
  if (value === 'true' || value === '1' || value === 'yes') {
    return 'true';
  }
  if (value === 'false' || value === '0' || value === 'no') {
    return 'false';
  }
  return 'auto';
}

export function parseGpuMode(raw) {
  const value = String(raw ?? 'auto').trim().toLowerCase();
  if (value === 'on' || value === 'true' || value === '1') {
    return 'on';
  }
  if (value === 'off' || value === 'false' || value === '0') {
    return 'off';
  }
  return 'auto';
}

export function parseExtraArgs(raw) {
  const text = String(raw ?? '').trim();
  if (!text) {
    return [];
  }
  return text.split(/\s+/).filter(Boolean);
}

export function parseMaxTabs(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    return DEFAULT_MAX_TABS;
  }
  return Math.max(MIN_MAX_TABS, Math.min(MAX_MAX_TABS, n));
}

export function normalizeUserUrl(input) {
  const trimmed = String(input || '').trim();
  if (!trimmed) {
    return null;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported protocol "${parsed.protocol}".`);
    }
    return parsed.toString();
  }
  if (/^(javascript|data|vbscript|file|blob|about):/i.test(trimmed)) {
    const scheme = trimmed.slice(0, trimmed.indexOf(':') + 1).toLowerCase();
    throw new Error(`Unsupported protocol "${scheme}".`);
  }
  if (!/\s/.test(trimmed)) {
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/|$)/i.test(trimmed);
    if (isLocal) {
      return new URL(`http://${trimmed}`).toString();
    }
    if (trimmed.includes('.')) {
      return new URL(`https://${trimmed}`).toString();
    }
  }
  return `https://www.bing.com/search?q=${encodeURIComponent(trimmed)}`;
}

export function sanitizeDownloadFilename(rawName) {
  const base = path.basename(String(rawName || '').replace(/\\/g, '/'));
  // Strip control chars, path separators, and leading dots so nothing can escape downloadsDir.
  const cleaned = base
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'download.bin';
  }
  if (cleaned.length <= 120) {
    return cleaned;
  }
  const ext = path.extname(cleaned).slice(0, 16);
  const stem = cleaned.slice(0, 120 - ext.length);
  return `${stem}${ext}`;
}

export function normalizeCdpUrl(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return '';
  }
  const parsed = new URL(trimmed);
  if (
    parsed.protocol !== 'http:' &&
    parsed.protocol !== 'https:' &&
    parsed.protocol !== 'ws:' &&
    parsed.protocol !== 'wss:'
  ) {
    throw new Error(`Unsupported CDP URL protocol "${parsed.protocol}". Expected http, https, ws, or wss.`);
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function normalizeViewerUrl(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return '';
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported viewer URL protocol "${parsed.protocol}". Expected http or https.`);
  }
  return parsed.toString();
}

export function sanitizeUrlForDisplay(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    parsed.username = '';
    parsed.password = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function extractCdpTarget(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.host || null;
  } catch {
    return null;
  }
}

export function readPersistedConfigSync(dataDir) {
  if (!dataDir) {
    return {};
  }
  const configPath = path.join(dataDir, 'config.json');
  try {
    const raw = fsSync.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed;
  } catch {
    return {};
  }
}

export function readChromeConfig(env = process.env, { dataDir } = {}) {
  const resolvedDataDir =
    String(dataDir || '').trim() ||
    env.OPENCHAMBER_SERVICE_DATA_DIR?.trim() ||
    path.dirname(FALLBACK_PROFILE_DIR);
  const persisted = readPersistedConfigSync(resolvedDataDir);

  const rawCdpUrl =
    env.OPENCHAMBER_CHROME_CDP_URL !== undefined && String(env.OPENCHAMBER_CHROME_CDP_URL).trim() !== ''
      ? env.OPENCHAMBER_CHROME_CDP_URL
      : persisted.cdpUrl;
  let cdpUrl = '';
  if (rawCdpUrl) {
    try {
      cdpUrl = normalizeCdpUrl(rawCdpUrl);
    } catch {
      cdpUrl = '';
    }
  }

  const rawViewerUrl =
    env.OPENCHAMBER_CHROME_VIEWER_URL !== undefined && String(env.OPENCHAMBER_CHROME_VIEWER_URL).trim() !== ''
      ? env.OPENCHAMBER_CHROME_VIEWER_URL
      : persisted.viewerUrl;
  let viewerUrl = '';
  if (rawViewerUrl) {
    try {
      viewerUrl = normalizeViewerUrl(rawViewerUrl);
    } catch {
      viewerUrl = '';
    }
  }

  const mode = cdpUrl ? 'cdp' : 'local';
  const cdpTarget = cdpUrl ? extractCdpTarget(cdpUrl) : null;

  const binOverride = env.OPENCHAMBER_CHROME_BIN?.trim() || env.CHROME_PATH?.trim() || '';
  const headlessMode = parseHeadlessMode(env.OPENCHAMBER_CHROME_HEADLESS);
  // Support legacy CHROME_DISABLE_GPU=1 as fallback when OPENCHAMBER_CHROME_GPU is unset.
  const gpuRaw = env.OPENCHAMBER_CHROME_GPU !== undefined
    ? env.OPENCHAMBER_CHROME_GPU
    : env.CHROME_DISABLE_GPU === '1'
      ? 'off'
      : 'auto';
  const gpuMode = parseGpuMode(gpuRaw);
  const proxy = env.OPENCHAMBER_CHROME_PROXY?.trim() || '';
  const extraArgs = parseExtraArgs(env.OPENCHAMBER_CHROME_ARGS);
  const rawDefaultUrl = env.OPENCHAMBER_CHROME_DEFAULT_URL?.trim() || '';
  let defaultUrl = '';
  if (rawDefaultUrl) {
    try {
      defaultUrl = normalizeUserUrl(rawDefaultUrl) || '';
    } catch {
      defaultUrl = '';
    }
  }
  const maxTabs = parseMaxTabs(env.OPENCHAMBER_CHROME_MAX_TABS);
  const timezone = env.TZ?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const disableXvfb = env.CHROME_DISABLE_XVFB === '1';

  return {
    mode,
    cdpUrl,
    cdpTarget,
    viewerUrl: viewerUrl || null,
    binOverride,
    headlessMode,
    gpuMode,
    proxy,
    extraArgs,
    defaultUrl,
    maxTabs,
    timezone,
    disableXvfb,
  };
}

export async function resolveChromeBinary({
  binOverride = '',
  platform = process.platform,
  existsFn = pathExists,
} = {}) {
  if (binOverride) {
    if (await existsFn(binOverride)) {
      return binOverride;
    }
    throw new Error(
      `Configured Chrome binary "${binOverride}" does not exist. ` +
      'Check OPENCHAMBER_CHROME_BIN (or CHROME_PATH) and ensure Chrome/Chromium is installed.',
    );
  }

  const candidates = getChromeCandidates(platform);
  for (const candidate of candidates) {
    if (await existsFn(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `No Chrome or Chromium binary found for platform "${platform}". ` +
    `Checked: ${candidates.join(', ')}. ` +
    'Install Google Chrome / Chromium or set OPENCHAMBER_CHROME_BIN to the executable path.',
  );
}

export async function detectGpuBackend({
  gpuMode = 'auto',
  platform = process.platform,
  existsFn = pathExists,
  readdirFn = fs.readdir,
} = {}) {
  if (gpuMode === 'off') {
    return { requested: false, backend: 'software' };
  }

  if (platform !== 'linux') {
    return {
      requested: gpuMode === 'on',
      backend: gpuMode === 'on' ? 'native-gpu' : 'software',
    };
  }

  const hasDxg = await existsFn('/dev/dxg');
  let hasRenderNode = false;
  try {
    const entries = await readdirFn('/dev/dri');
    hasRenderNode = Array.isArray(entries) && entries.some((name) => /^renderD\d+$/.test(name));
  } catch {
    hasRenderNode = false;
  }

  if (hasDxg && hasRenderNode) {
    return { requested: true, backend: 'wsl-d3d12' };
  }
  if (hasRenderNode) {
    return { requested: true, backend: 'linux-egl' };
  }
  if (gpuMode === 'on') {
    return { requested: true, backend: hasDxg ? 'wsl-d3d12' : 'linux-egl' };
  }
  return { requested: false, backend: 'software' };
}
