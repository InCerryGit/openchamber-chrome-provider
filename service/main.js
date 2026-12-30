// src/service/main.js
import crypto from "node:crypto";
import fs3 from "node:fs/promises";
import http from "node:http";

// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = /* @__PURE__ */ new WeakMap();
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== void 0)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1e3));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;

// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);

// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_IDLE_MS = 10 * 6e4;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);

// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_SCHEDULE_IDLE_MS = 10 * 6e4;
var MENTIONS_IDLE_MS = 10 * 6e4;

// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 6e4;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "TOO_MANY_NOTIFICATIONS",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);

// node_modules/@openchamber/sdk/dist/service-bytes.js
var GUEST_SERVICE_BYTES_MAX = 67108864;

// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_PROVIDER_PATH = "/browser-control";
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 6e4;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var isBrowserControlAction = (value) => CONTROL_ACTIONS.has(value);
var readContext = (wire) => {
  const directory = wire?.directory;
  const sessionId = wire?.sessionId;
  return {
    directory: String(directory) === directory && directory.length > 0 ? directory : null,
    sessionId: String(sessionId) === sessionId && sessionId.length > 0 ? sessionId : null
  };
};
var readBrowserProviderRequest = (body) => {
  let wire;
  try {
    const parsed = JSON.parse(body);
    if (Object(parsed) !== parsed || parsed === null)
      return null;
    wire = parsed;
  } catch {
    return null;
  }
  const { requestId, action, parameters, context } = wire;
  if (String(requestId) !== requestId || requestId.length === 0)
    return null;
  if (String(action) !== action || !isBrowserControlAction(action))
    return null;
  if (Object(parameters) !== parameters)
    return null;
  return { requestId, action, parameters, context: readContext(context) };
};
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 6e4;
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 6e4;
var TRACKER_PROVIDER_IDLE_MS = 10 * 6e4;
var QUOTA_PROVIDER_IDLE_MS = 10 * 6e4;

// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_FRAME_PATH = "/surface/frame";
var SURFACE_INPUT_PATH = "/surface/input";
var SURFACE_CONTROL_PATH = "/surface/control";
var SURFACE_RESIZE_PATH = "/surface/resize";
var SURFACE_CLIPBOARD_PATH = "/surface/clipboard";
var SURFACE_SEQ_HEADER = "x-surface-seq";
var SURFACE_WIDTH_HEADER = "x-surface-width";
var SURFACE_HEIGHT_HEADER = "x-surface-height";
var SURFACE_TITLE_HEADER = "x-surface-title";
var SURFACE_AGENT_ACTIVE_HEADER = "x-surface-agent-active";
var SURFACE_FRAME_SEQ_HEADER = "x-surface-frame-seq";
var SURFACE_FRAME_WAIT_MS = 25e3;
var SURFACE_INPUT_BATCH_MAX = 256;
var SURFACE_TEXT_MAX = 64e3;
var SURFACE_TITLE_MAX = 200;
var SURFACE_DIMENSION_MAX = 16384;
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var isFiniteNumber = (value) => Number(value) === value && Number.isFinite(value);
var isBool = (value) => value === true || value === false;
var isText = (value) => String(value) === value;
var readModifiers = (value) => {
  if (Object(value) !== value || value === null)
    return null;
  const wire = value;
  if (!isBool(wire.alt) || !isBool(wire.ctrl) || !isBool(wire.meta) || !isBool(wire.shift))
    return null;
  return { alt: wire.alt, ctrl: wire.ctrl, meta: wire.meta, shift: wire.shift };
};
var readEvent = (value) => {
  if (value.type === "text") {
    if (!isText(value.text) || value.text.length > SURFACE_TEXT_MAX)
      return null;
    return { type: "text", text: value.text };
  }
  const modifiers = readModifiers(value.modifiers);
  if (!modifiers)
    return null;
  if (value.type === "pointer") {
    if (value.action !== "down" && value.action !== "up" && value.action !== "move")
      return null;
    if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y) || !isFiniteNumber(value.button) || !isFiniteNumber(value.buttons))
      return null;
    return { type: "pointer", action: value.action, x: value.x, y: value.y, button: value.button, buttons: value.buttons, modifiers };
  }
  if (value.type === "wheel") {
    if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y) || !isFiniteNumber(value.deltaX) || !isFiniteNumber(value.deltaY))
      return null;
    return { type: "wheel", x: value.x, y: value.y, deltaX: value.deltaX, deltaY: value.deltaY, modifiers };
  }
  if (value.type === "key") {
    if (value.action !== "down" && value.action !== "up")
      return null;
    if (!isText(value.key) || !isText(value.code) || value.key.length > 64 || value.code.length > 64)
      return null;
    if (value.keyCode === void 0)
      return { type: "key", action: value.action, key: value.key, code: value.code, modifiers };
    if (!isFiniteNumber(value.keyCode) || !Number.isInteger(value.keyCode) || value.keyCode < 0 || value.keyCode > 255)
      return null;
    return { type: "key", action: value.action, key: value.key, code: value.code, keyCode: value.keyCode, modifiers };
  }
  return null;
};
var readSurfaceInputBatch = (body) => {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (Object(parsed) !== parsed || parsed === null || !Array.isArray(parsed.events))
    return null;
  if (parsed.events.length > SURFACE_INPUT_BATCH_MAX)
    return null;
  const events = [];
  for (const item of parsed.events) {
    if (Object(item) !== item || item === null)
      return null;
    const event = readEvent(item);
    if (!event)
      return null;
    events.push(event);
  }
  return { events };
};
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
var readSurfaceControlNotice = (body) => {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (Object(parsed) !== parsed || parsed === null)
    return null;
  const { controller, viewer } = parsed;
  if (!isText(controller) || !CONTROLLERS.has(controller))
    return null;
  const notice = { controller };
  if (controller === "user" && isText(viewer) && viewer.length > 0)
    notice.viewer = viewer;
  return notice;
};
var readSurfaceResizeRequest = (body) => {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (Object(parsed) !== parsed || parsed === null)
    return null;
  const { width, height } = parsed;
  if (!isFiniteNumber(width) || !isFiniteNumber(height))
    return null;
  if (width < 1 || height < 1 || width > SURFACE_DIMENSION_MAX || height > SURFACE_DIMENSION_MAX)
    return null;
  return { width: Math.round(width), height: Math.round(height) };
};

// src/service/browser-manager.js
import { spawn } from "node:child_process";
import fs2 from "node:fs/promises";
import path2 from "node:path";
import { chromium } from "playwright-core";

// src/service/config.js
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
var DEFAULT_MAX_TABS = 20;
var MIN_MAX_TABS = 2;
var MAX_MAX_TABS = 100;
var DEFAULT_XVFB_PATH = "/usr/bin/Xvfb";
var FALLBACK_PROFILE_DIR = path.join(os.homedir(), ".config", "openchamber", "chrome-provider-profile");
var LINUX_CHROME_CANDIDATES = [
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium"
];
var MACOS_CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium"
];
var WINDOWS_CHROME_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
];
function getChromeCandidates(platform = process.platform) {
  if (platform === "darwin") {
    return MACOS_CHROME_CANDIDATES;
  }
  if (platform === "win32") {
    return WINDOWS_CHROME_CANDIDATES;
  }
  return LINUX_CHROME_CANDIDATES;
}
async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}
function parseHeadlessMode(raw) {
  const value = String(raw ?? "auto").trim().toLowerCase();
  if (value === "true" || value === "1" || value === "yes") {
    return "true";
  }
  if (value === "false" || value === "0" || value === "no") {
    return "false";
  }
  return "auto";
}
function parseGpuMode(raw) {
  const value = String(raw ?? "auto").trim().toLowerCase();
  if (value === "on" || value === "true" || value === "1") {
    return "on";
  }
  if (value === "off" || value === "false" || value === "0") {
    return "off";
  }
  return "auto";
}
function parseExtraArgs(raw) {
  const text = String(raw ?? "").trim();
  if (!text) {
    return [];
  }
  return text.split(/\s+/).filter(Boolean);
}
function parseMaxTabs(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    return DEFAULT_MAX_TABS;
  }
  return Math.max(MIN_MAX_TABS, Math.min(MAX_MAX_TABS, n));
}
function normalizeUserUrl(input) {
  const trimmed = String(input || "").trim();
  if (!trimmed) {
    return null;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Unsupported protocol "${parsed.protocol}".`);
    }
    return parsed.toString();
  }
  if (/^(javascript|data|vbscript|file|blob|about):/i.test(trimmed)) {
    const scheme = trimmed.slice(0, trimmed.indexOf(":") + 1).toLowerCase();
    throw new Error(`Unsupported protocol "${scheme}".`);
  }
  if (!/\s/.test(trimmed)) {
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/|$)/i.test(trimmed);
    if (isLocal) {
      return new URL(`http://${trimmed}`).toString();
    }
    if (trimmed.includes(".")) {
      return new URL(`https://${trimmed}`).toString();
    }
  }
  return `https://www.bing.com/search?q=${encodeURIComponent(trimmed)}`;
}
function sanitizeDownloadFilename(rawName) {
  const base = path.basename(String(rawName || "").replace(/\\/g, "/"));
  const cleaned = base.replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "_").replace(/^\.+/, "").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return "download.bin";
  }
  if (cleaned.length <= 120) {
    return cleaned;
  }
  const ext = path.extname(cleaned).slice(0, 16);
  const stem = cleaned.slice(0, 120 - ext.length);
  return `${stem}${ext}`;
}
function normalizeCdpUrl(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return "";
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error(`Unsupported CDP URL protocol "${parsed.protocol}". Expected http, https, ws, or wss.`);
  }
  return parsed.toString().replace(/\/+$/, "");
}
function normalizeViewerUrl(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return "";
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported viewer URL protocol "${parsed.protocol}". Expected http or https.`);
  }
  return parsed.toString();
}
function extractCdpTarget(raw) {
  const trimmed = String(raw ?? "").trim();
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
function readPersistedConfigSync(dataDir) {
  if (!dataDir) {
    return {};
  }
  const configPath = path.join(dataDir, "config.json");
  try {
    const raw = fsSync.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed;
  } catch {
    return {};
  }
}
function readChromeConfig(env = process.env, { dataDir } = {}) {
  const resolvedDataDir = String(dataDir || "").trim() || env.OPENCHAMBER_SERVICE_DATA_DIR?.trim() || path.dirname(FALLBACK_PROFILE_DIR);
  const persisted = readPersistedConfigSync(resolvedDataDir);
  const rawCdpUrl = env.OPENCHAMBER_CHROME_CDP_URL !== void 0 && String(env.OPENCHAMBER_CHROME_CDP_URL).trim() !== "" ? env.OPENCHAMBER_CHROME_CDP_URL : persisted.cdpUrl;
  let cdpUrl = "";
  if (rawCdpUrl) {
    try {
      cdpUrl = normalizeCdpUrl(rawCdpUrl);
    } catch {
      cdpUrl = "";
    }
  }
  const rawViewerUrl = env.OPENCHAMBER_CHROME_VIEWER_URL !== void 0 && String(env.OPENCHAMBER_CHROME_VIEWER_URL).trim() !== "" ? env.OPENCHAMBER_CHROME_VIEWER_URL : persisted.viewerUrl;
  let viewerUrl = "";
  if (rawViewerUrl) {
    try {
      viewerUrl = normalizeViewerUrl(rawViewerUrl);
    } catch {
      viewerUrl = "";
    }
  }
  const mode = cdpUrl ? "cdp" : "local";
  const cdpTarget = cdpUrl ? extractCdpTarget(cdpUrl) : null;
  const binOverride = env.OPENCHAMBER_CHROME_BIN?.trim() || env.CHROME_PATH?.trim() || "";
  const headlessMode = parseHeadlessMode(env.OPENCHAMBER_CHROME_HEADLESS);
  const gpuRaw = env.OPENCHAMBER_CHROME_GPU !== void 0 ? env.OPENCHAMBER_CHROME_GPU : env.CHROME_DISABLE_GPU === "1" ? "off" : "auto";
  const gpuMode = parseGpuMode(gpuRaw);
  const proxy = env.OPENCHAMBER_CHROME_PROXY?.trim() || "";
  const extraArgs = parseExtraArgs(env.OPENCHAMBER_CHROME_ARGS);
  const rawDefaultUrl = env.OPENCHAMBER_CHROME_DEFAULT_URL?.trim() || "";
  let defaultUrl = "";
  if (rawDefaultUrl) {
    try {
      defaultUrl = normalizeUserUrl(rawDefaultUrl) || "";
    } catch {
      defaultUrl = "";
    }
  }
  const maxTabs = parseMaxTabs(env.OPENCHAMBER_CHROME_MAX_TABS);
  const timezone = env.TZ?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const disableXvfb = env.CHROME_DISABLE_XVFB === "1";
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
    disableXvfb
  };
}
async function resolveChromeBinary({
  binOverride = "",
  platform = process.platform,
  existsFn = pathExists
} = {}) {
  if (binOverride) {
    if (await existsFn(binOverride)) {
      return binOverride;
    }
    throw new Error(
      `Configured Chrome binary "${binOverride}" does not exist. Check OPENCHAMBER_CHROME_BIN (or CHROME_PATH) and ensure Chrome/Chromium is installed.`
    );
  }
  const candidates = getChromeCandidates(platform);
  for (const candidate of candidates) {
    if (await existsFn(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `No Chrome or Chromium binary found for platform "${platform}". Checked: ${candidates.join(", ")}. Install Google Chrome / Chromium or set OPENCHAMBER_CHROME_BIN to the executable path.`
  );
}
async function detectGpuBackend({
  gpuMode = "auto",
  platform = process.platform,
  existsFn = pathExists,
  readdirFn = fs.readdir
} = {}) {
  if (gpuMode === "off") {
    return { requested: false, backend: "software" };
  }
  if (platform !== "linux") {
    return {
      requested: gpuMode === "on",
      backend: gpuMode === "on" ? "native-gpu" : "software"
    };
  }
  const hasDxg = await existsFn("/dev/dxg");
  let hasRenderNode = false;
  try {
    const entries = await readdirFn("/dev/dri");
    hasRenderNode = Array.isArray(entries) && entries.some((name) => /^renderD\d+$/.test(name));
  } catch {
    hasRenderNode = false;
  }
  if (hasDxg && hasRenderNode) {
    return { requested: true, backend: "wsl-d3d12" };
  }
  if (hasRenderNode) {
    return { requested: true, backend: "linux-egl" };
  }
  if (gpuMode === "on") {
    return { requested: true, backend: hasDxg ? "wsl-d3d12" : "linux-egl" };
  }
  return { requested: false, backend: "software" };
}

// src/service/browser-manager.js
var VIEWPORT_PRESETS = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1280, height: 800 }
};
var ZOOM_LEVELS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
var MAX_CONSOLE_PROBLEMS = 50;
var MAX_SURFACE_DIM = 1920;
var MIN_SURFACE_DIM = 240;
var MIN_ZOOM_WIDTH = 320;
var MAX_ZOOM_WIDTH = 2560;
var MIN_ZOOM_HEIGHT = 320;
var MAX_ZOOM_HEIGHT = 2e3;
var MIN_CLIENT_DPR = 1;
var MAX_CLIENT_DPR = 3;
var DIALOG_AUTO_DISMISS_MS = 6e4;
var FILE_CHOOSER_AUTO_CANCEL_MS = 12e4;
var MAX_DOWNLOAD_HISTORY = 30;
var DOWNLOAD_RETENTION_MS = 24 * 60 * 60 * 1e3;
function normalizeZoomPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return 100;
  }
  const minZoom = ZOOM_LEVELS[0];
  const maxZoom = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
  return Math.max(minZoom, Math.min(maxZoom, Math.round(n)));
}
function stepZoomPercent(current, direction) {
  const cur = normalizeZoomPercent(current);
  if (direction === "reset") {
    return 100;
  }
  if (direction === "in") {
    const next = ZOOM_LEVELS.find((level) => level > cur);
    return next ?? ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
  }
  if (direction === "out") {
    for (let i = ZOOM_LEVELS.length - 1; i >= 0; i -= 1) {
      if (ZOOM_LEVELS[i] < cur) {
        return ZOOM_LEVELS[i];
      }
    }
    return ZOOM_LEVELS[0];
  }
  return cur;
}
function applyZoomToViewport(baseSize, zoomPercent = 100) {
  const baseWidth = Math.max(MIN_SURFACE_DIM, Math.round(Number(baseSize?.width) || 1280));
  const baseHeight = Math.max(MIN_SURFACE_DIM, Math.round(Number(baseSize?.height) || 800));
  const zoom = normalizeZoomPercent(zoomPercent);
  if (zoom === 100) {
    return { width: baseWidth, height: baseHeight };
  }
  const factor = zoom / 100;
  return {
    width: Math.max(MIN_ZOOM_WIDTH, Math.min(MAX_ZOOM_WIDTH, Math.round(baseWidth / factor))),
    height: Math.max(MIN_ZOOM_HEIGHT, Math.min(MAX_ZOOM_HEIGHT, Math.round(baseHeight / factor)))
  };
}
function clampClientDpr(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return 1;
  }
  return Math.max(MIN_CLIENT_DPR, Math.min(MAX_CLIENT_DPR, n));
}
function normalizeSurfaceDimensions(rawWidth, rawHeight) {
  let width = Math.max(1, Math.round(rawWidth));
  let height = Math.max(1, Math.round(rawHeight));
  const maxSide = Math.max(width, height);
  if (maxSide > MAX_SURFACE_DIM) {
    const scale = MAX_SURFACE_DIM / maxSide;
    width = Math.max(MIN_SURFACE_DIM, Math.round(width * scale));
    height = Math.max(MIN_SURFACE_DIM, Math.round(height * scale));
  }
  width = Math.max(MIN_SURFACE_DIM, width);
  height = Math.max(MIN_SURFACE_DIM, height);
  return { width, height };
}
function computeLogicalSurfaceSize(rawWidth, rawHeight, dpr = 1) {
  const safeDpr = clampClientDpr(dpr);
  return normalizeSurfaceDimensions(rawWidth / safeDpr, rawHeight / safeDpr);
}
function isTargetClosedError(err) {
  const msg = String(err?.message || err || "");
  return msg.includes("Target closed") || msg.includes("Target page, context or browser has been closed") || msg.includes("Session closed") || msg.includes("Browser has been closed") || msg.includes("Execution context was destroyed");
}
async function findFreeDisplayNumber() {
  for (let n = 91; n <= 199; n += 1) {
    const lockExists = await pathExists(`/tmp/.X${n}-lock`);
    const sockExists = await pathExists(`/tmp/.X11-unix/X${n}`);
    if (!lockExists && !sockExists) {
      return n;
    }
  }
  return 99;
}
var BrowserManager = class {
  constructor(env = process.env) {
    this.config = readChromeConfig(env);
    this.mode = this.config.mode;
    this.context = null;
    this.cdpBrowser = null;
    this.cdpContextPageHandler = null;
    this.cdpContextCloseHandler = null;
    this.launchPromise = null;
    this.closing = false;
    this.xvfbProc = null;
    this.xvfbDisplay = null;
    this.activeDisplay = null;
    this.gpuRequested = false;
    this.gpuBackend = "software";
    this.gpuFallback = false;
    this.tabs = /* @__PURE__ */ new Map();
    this.pageToId = /* @__PURE__ */ new WeakMap();
    this.cdpSessions = /* @__PURE__ */ new Map();
    this.pendingDialogs = /* @__PURE__ */ new Map();
    this.nextDialogSeq = 1;
    this.pendingFileChoosers = /* @__PURE__ */ new Map();
    this.nextFileChooserSeq = 1;
    this.stagedUploadFiles = /* @__PURE__ */ new Set();
    this.downloads = /* @__PURE__ */ new Map();
    this.nextDownloadSeq = 1;
    this.nextTabSeq = 1;
    this.activeTabId = null;
    this.pendingBackgroundCount = 0;
    this.viewportMode = "auto";
    this.zoomPercent = 100;
    this.clientDpr = 1;
    this.hasHostSurfaceResize = false;
    this.rawHostSurfaceSize = null;
    this.hostSurfaceSize = null;
    this.panelHintSize = null;
    this.surfaceSize = { width: 1280, height: 800 };
    this.activeTabListeners = /* @__PURE__ */ new Set();
    this.pageUpdateListeners = /* @__PURE__ */ new Set();
    this.contextResetListeners = /* @__PURE__ */ new Set();
  }
  onActiveTabChange(listener) {
    this.activeTabListeners.add(listener);
    return () => this.activeTabListeners.delete(listener);
  }
  onPageUpdate(listener) {
    this.pageUpdateListeners.add(listener);
    return () => this.pageUpdateListeners.delete(listener);
  }
  onContextReset(listener) {
    this.contextResetListeners.add(listener);
    return () => this.contextResetListeners.delete(listener);
  }
  notifyPageUpdated(tabId, reason = "update") {
    if (tabId !== this.activeTabId) {
      return;
    }
    for (const listener of this.pageUpdateListeners) {
      try {
        listener(tabId, reason);
      } catch {
      }
    }
  }
  notifyActiveTabChanged() {
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) ?? null : null;
    for (const listener of this.activeTabListeners) {
      try {
        listener(active);
      } catch {
      }
    }
  }
  notifyContextReset() {
    for (const listener of this.contextResetListeners) {
      try {
        listener();
      } catch {
      }
    }
  }
  resolveDataDir() {
    const dataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR?.trim();
    if (dataDir) {
      return dataDir;
    }
    return path2.dirname(FALLBACK_PROFILE_DIR);
  }
  resolveProfileDir() {
    const dataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR?.trim();
    if (dataDir) {
      return path2.join(dataDir, "chrome-profile");
    }
    return FALLBACK_PROFILE_DIR;
  }
  resolveDownloadsDir() {
    return path2.join(this.resolveDataDir(), "downloads");
  }
  resolveUploadsDir() {
    return path2.join(this.resolveDataDir(), "uploads");
  }
  async resolveChromePath() {
    return resolveChromeBinary({ binOverride: this.config.binOverride });
  }
  shouldPreserveExternalViewport() {
    return this.mode === "cdp" && this.viewportMode === "auto" && this.zoomPercent === 100;
  }
  getTabViewportSize(tab) {
    if (this.mode === "cdp") {
      if (tab?.viewportOverridden && tab?.viewport?.width > 0 && tab?.viewport?.height > 0) {
        return { width: tab.viewport.width, height: tab.viewport.height };
      }
      if (tab?.nativeViewport?.width > 0 && tab?.nativeViewport?.height > 0) {
        return { width: tab.nativeViewport.width, height: tab.nativeViewport.height };
      }
    }
    const pageViewport = tab?.page?.viewportSize?.();
    if (pageViewport?.width > 0 && pageViewport?.height > 0) {
      return pageViewport;
    }
    if (tab?.nativeViewport?.width > 0 && tab?.nativeViewport?.height > 0) {
      return { width: tab.nativeViewport.width, height: tab.nativeViewport.height };
    }
    return this.resolveTargetViewportSize();
  }
  async #applyTabViewportSize(tab, target, modeLabel = null) {
    if (this.mode === "cdp") {
      const cdp = await this.getOrCreateCdpSession(tab);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: target.width,
        height: target.height,
        deviceScaleFactor: 0,
        mobile: this.viewportMode === "mobile"
      });
    } else {
      await tab.page.setViewportSize(target);
    }
    tab.viewportOverridden = true;
    tab.viewport = {
      mode: modeLabel ?? (this.viewportMode === "auto" ? this.#inferViewportMode(target.width, target.height) : this.viewportMode),
      width: target.width,
      height: target.height
    };
  }
  async #restoreExternalNativeViewport(tab) {
    try {
      const cdp = await this.getOrCreateCdpSession(tab);
      await cdp.send("Emulation.clearDeviceMetricsOverride");
      const metrics = await cdp.send("Page.getLayoutMetrics").catch(() => null);
      const cssViewport = metrics?.cssVisualViewport ?? metrics?.visualViewport ?? metrics?.cssLayoutViewport ?? metrics?.layoutViewport;
      const width = Math.round(Number(cssViewport?.clientWidth) || 0);
      const height = Math.round(Number(cssViewport?.clientHeight) || 0);
      if (width > 0 && height > 0) {
        tab.nativeViewport = { width, height };
      }
    } catch {
    }
    tab.viewportOverridden = false;
    tab.viewport = null;
    return this.getTabViewportSize(tab);
  }
  #resolveBaseViewportSize() {
    if (this.viewportMode === "desktop") {
      return { ...VIEWPORT_PRESETS.desktop };
    }
    if (this.viewportMode === "mobile") {
      return { ...VIEWPORT_PRESETS.mobile };
    }
    if (this.hostSurfaceSize) {
      return { ...this.hostSurfaceSize };
    }
    if (this.panelHintSize) {
      return { ...this.panelHintSize };
    }
    return { ...this.surfaceSize };
  }
  resolveTargetViewportSize() {
    return applyZoomToViewport(this.#resolveBaseViewportSize(), this.zoomPercent);
  }
  async #ensureXvfb() {
    if (this.xvfbProc && this.xvfbProc.exitCode === null && this.xvfbDisplay) {
      return this.xvfbDisplay;
    }
    if (this.config.disableXvfb || process.platform !== "linux") {
      return null;
    }
    if (!await pathExists(DEFAULT_XVFB_PATH)) {
      return null;
    }
    const displayNum = await findFreeDisplayNumber();
    const display = `:${displayNum}`;
    const proc = spawn(
      DEFAULT_XVFB_PATH,
      [display, "-screen", "0", "1920x1080x24", "-ac", "+render", "-noreset"],
      { stdio: ["ignore", "ignore", "ignore"] }
    );
    proc.once("exit", () => {
      if (this.xvfbProc === proc) {
        this.xvfbProc = null;
        this.xvfbDisplay = null;
      }
    });
    const lockPath = `/tmp/.X${displayNum}-lock`;
    const sockPath = `/tmp/.X11-unix/X${displayNum}`;
    const deadline = Date.now() + 3e3;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        return null;
      }
      if (await pathExists(sockPath) || await pathExists(lockPath)) {
        await new Promise((r) => setTimeout(r, 150));
        if (proc.exitCode !== null) {
          return null;
        }
        this.xvfbProc = proc;
        this.xvfbDisplay = display;
        return display;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    proc.kill("SIGTERM");
    return null;
  }
  #stopXvfb() {
    const proc = this.xvfbProc;
    this.xvfbProc = null;
    this.xvfbDisplay = null;
    if (proc && proc.exitCode === null) {
      try {
        proc.kill("SIGTERM");
      } catch {
      }
    }
  }
  async #resolveLaunchDisplay() {
    if (this.config.headlessMode === "true") {
      return null;
    }
    if (process.platform === "linux") {
      const xvfbDisplay = await this.#ensureXvfb();
      if (xvfbDisplay) {
        return xvfbDisplay;
      }
      const existingDisplay = process.env.DISPLAY?.trim();
      if (existingDisplay) {
        return existingDisplay;
      }
      if (this.config.headlessMode === "false") {
        throw new Error(
          "OPENCHAMBER_CHROME_HEADLESS=false requires Xvfb or an active DISPLAY on Linux, but neither was found. Install xvfb or set OPENCHAMBER_CHROME_HEADLESS=auto."
        );
      }
      return null;
    }
    return this.config.headlessMode === "false" ? "native" : null;
  }
  #resetContextState(closedContext) {
    if (this.context !== closedContext) {
      return;
    }
    this.#clearAllDialogs();
    this.#clearAllFileChoosers();
    if (this.cdpContextPageHandler && closedContext?.off) {
      closedContext.off("page", this.cdpContextPageHandler);
    }
    if (this.cdpContextCloseHandler && closedContext?.off) {
      closedContext.off("close", this.cdpContextCloseHandler);
    }
    this.cdpContextPageHandler = null;
    this.cdpContextCloseHandler = null;
    this.cdpBrowser = null;
    this.context = null;
    this.tabs.clear();
    this.cdpSessions.clear();
    this.activeTabId = null;
    this.notifyContextReset();
    this.notifyActiveTabChanged();
  }
  #isInternalBrowserPage(page) {
    try {
      const url = page.url() || "";
      return url.startsWith("chrome-extension://") || url.startsWith("devtools://");
    } catch {
      return false;
    }
  }
  async #connectOverCdp() {
    const browser = await chromium.connectOverCDP(this.config.cdpUrl);
    this.cdpBrowser = browser;
    this.activeDisplay = "cdp";
    this.gpuRequested = false;
    this.gpuBackend = "external-cdp";
    this.gpuFallback = false;
    const existingContexts = browser.contexts();
    const context = existingContexts.length > 0 ? existingContexts[0] : await browser.newContext({ acceptDownloads: true });
    this.context = context;
    const onClose = () => {
      this.#resetContextState(context);
    };
    const onPage = (page) => {
      if (this.pageToId.has(page) || this.#isInternalBrowserPage(page)) {
        return;
      }
      const isBackground = this.pendingBackgroundCount > 0;
      const record = this.#registerPage(page, {
        createdByAgent: isBackground,
        ownerSessionId: null
      });
      if (!isBackground || !this.activeTabId) {
        this.setActiveTab(record.id);
      }
    };
    this.cdpContextCloseHandler = onClose;
    this.cdpContextPageHandler = onPage;
    context.on("close", onClose);
    context.on("page", onPage);
    browser.on("disconnected", onClose);
    const existingPages = context.pages().filter((page) => !page.isClosed() && !this.#isInternalBrowserPage(page));
    if (existingPages.length > 0) {
      for (const page of existingPages) {
        this.#registerPage(page, { createdByAgent: false, ownerSessionId: null });
      }
      const firstId = this.tabs.keys().next().value;
      if (firstId) {
        this.setActiveTab(firstId);
      }
    } else {
      const page = await context.newPage();
      const record = this.#registerPage(page, { createdByAgent: false, ownerSessionId: null });
      this.setActiveTab(record.id);
    }
    return context;
  }
  async ensureContext() {
    if (this.closing) {
      throw new Error("Browser service is shutting down.");
    }
    if (this.context) {
      const browser = this.context.browser();
      if (!browser || browser.isConnected()) {
        return this.context;
      }
      this.#resetContextState(this.context);
    }
    if (this.launchPromise) {
      return this.launchPromise;
    }
    this.launchPromise = this.#launch().finally(() => {
      this.launchPromise = null;
    });
    return this.launchPromise;
  }
  async #launchPersistent({ userDataDir, executablePath, initialSize, display, gpuBackend }) {
    const isHeaded = Boolean(display);
    const args = [
      `--window-size=${initialSize.width},${initialSize.height}`,
      "--disable-dev-shm-usage",
      "--disable-blink-features=AutomationControlled",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-infobars",
      "--lang=zh-CN",
      "--accept-lang=zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7"
    ];
    if (!isHeaded) {
      args.unshift("--headless=new");
    }
    if (typeof process.getuid === "function" && process.getuid() === 0) {
      args.push("--no-sandbox", "--disable-setuid-sandbox");
    }
    const env = { ...process.env, TZ: this.config.timezone };
    if (isHeaded && display !== "native") {
      env.DISPLAY = display;
    }
    const ignoreDefaultArgs = ["--enable-automation"];
    if (gpuBackend === "wsl-d3d12" || gpuBackend === "linux-egl") {
      if (gpuBackend === "wsl-d3d12") {
        env.GALLIUM_DRIVER = "d3d12";
        env.LIBGL_ALWAYS_SOFTWARE = "0";
      }
      args.push(
        "--enable-gpu",
        "--ignore-gpu-blocklist",
        "--use-gl=angle",
        "--use-angle=gl-egl",
        "--enable-gpu-rasterization",
        "--enable-zero-copy"
      );
      ignoreDefaultArgs.push(
        "--use-gl=angle",
        "--use-angle=swiftshader-webgl",
        "--enable-unsafe-swiftshader"
      );
    }
    if (this.config.extraArgs.length > 0) {
      args.push(...this.config.extraArgs);
    }
    const launchOptions = {
      executablePath,
      headless: false,
      // Controlled explicitly via private Xvfb/DISPLAY or --headless=new above
      acceptDownloads: true,
      env,
      args,
      ignoreDefaultArgs,
      viewport: { ...initialSize },
      locale: "zh-CN",
      timezoneId: this.config.timezone
    };
    if (this.config.proxy) {
      launchOptions.proxy = { server: this.config.proxy };
    }
    return chromium.launchPersistentContext(userDataDir, launchOptions);
  }
  async #launch() {
    if (this.mode === "cdp") {
      return this.#connectOverCdp();
    }
    const userDataDir = this.resolveProfileDir();
    const executablePath = await this.resolveChromePath();
    await fs2.mkdir(userDataDir, { recursive: true });
    const initialSize = this.resolveTargetViewportSize();
    this.surfaceSize = { ...initialSize };
    const display = await this.#resolveLaunchDisplay();
    this.activeDisplay = display;
    const gpuPlan = await detectGpuBackend({ gpuMode: this.config.gpuMode });
    const wantGpu = Boolean(display) && gpuPlan.requested;
    this.gpuRequested = wantGpu;
    this.gpuBackend = wantGpu ? gpuPlan.backend : "software";
    this.gpuFallback = false;
    let context;
    if (wantGpu) {
      try {
        context = await this.#launchPersistent({
          userDataDir,
          executablePath,
          initialSize,
          display,
          gpuBackend: gpuPlan.backend
        });
      } catch {
        this.gpuBackend = "software";
        this.gpuFallback = true;
        context = await this.#launchPersistent({
          userDataDir,
          executablePath,
          initialSize,
          display,
          gpuBackend: "software"
        });
      }
    } else {
      context = await this.#launchPersistent({
        userDataDir,
        executablePath,
        initialSize,
        display,
        gpuBackend: "software"
      });
    }
    this.context = context;
    context.on("close", () => {
      this.#resetContextState(context);
    });
    const browser = context.browser();
    browser?.on("disconnected", () => {
      this.#resetContextState(context);
    });
    context.on("page", (page) => {
      if (this.pageToId.has(page)) {
        return;
      }
      const isBackground = this.pendingBackgroundCount > 0;
      const record = this.#registerPage(page, {
        createdByAgent: isBackground,
        ownerSessionId: null
      });
      const targetSize = this.resolveTargetViewportSize();
      void page.setViewportSize(targetSize).then(() => {
        record.viewport = {
          mode: this.#inferViewportMode(targetSize.width, targetSize.height),
          width: targetSize.width,
          height: targetSize.height
        };
      }).catch(() => void 0);
      if (!isBackground || !this.activeTabId) {
        this.setActiveTab(record.id);
      }
    });
    const existingPages = context.pages();
    if (existingPages.length > 0) {
      for (const page of existingPages) {
        this.#registerPage(page, { createdByAgent: false, ownerSessionId: null });
      }
      const firstId = this.tabs.keys().next().value;
      if (firstId) {
        this.setActiveTab(firstId);
      }
    } else {
      const page = await context.newPage();
      const record = this.#registerPage(page, { createdByAgent: false, ownerSessionId: null });
      this.setActiveTab(record.id);
    }
    return context;
  }
  async getOrCreateCdpSession(record) {
    if (!record || record.page.isClosed()) {
      throw new Error("Target tab is already closed.");
    }
    const existing = this.cdpSessions.get(record.id);
    if (existing) {
      return existing;
    }
    const cdp = await record.page.context().newCDPSession(record.page);
    this.cdpSessions.set(record.id, cdp);
    cdp.on("close", () => {
      if (this.cdpSessions.get(record.id) === cdp) {
        this.cdpSessions.delete(record.id);
      }
    });
    return cdp;
  }
  async detachCdpSession(tabId) {
    const cdp = this.cdpSessions.get(tabId);
    if (!cdp) {
      return;
    }
    this.cdpSessions.delete(tabId);
    await cdp.send("Page.stopScreencast").catch(() => void 0);
    await cdp.detach().catch(() => void 0);
  }
  #pickAdjacentTabId(closingTabId) {
    const keys = [...this.tabs.keys()];
    const idx = keys.indexOf(closingTabId);
    if (idx === -1) {
      return keys.length > 0 ? keys[keys.length - 1] : null;
    }
    if (idx > 0) {
      return keys[idx - 1];
    }
    return keys.length > 1 ? keys[1] : null;
  }
  async #refreshTabMetadata(record) {
    if (!record || record.page.isClosed()) {
      return;
    }
    try {
      const url = record.page.url();
      if (url) {
        record.cachedUrl = url;
      }
      const title = await record.page.title();
      if (typeof title === "string") {
        record.cachedTitle = title;
      }
    } catch {
    }
  }
  #clearDialogsForTab(tabId) {
    for (const [dialogId, entry] of [...this.pendingDialogs.entries()]) {
      if (entry.tabId !== tabId) {
        continue;
      }
      clearTimeout(entry.timer);
      this.pendingDialogs.delete(dialogId);
      void entry.dialog.dismiss().catch(() => void 0);
    }
  }
  #clearAllDialogs() {
    for (const [dialogId, entry] of [...this.pendingDialogs.entries()]) {
      clearTimeout(entry.timer);
      this.pendingDialogs.delete(dialogId);
      void entry.dialog.dismiss().catch(() => void 0);
    }
  }
  #clearFileChoosersForTab(tabId) {
    for (const [chooserId, entry] of [...this.pendingFileChoosers.entries()]) {
      if (entry.tabId !== tabId) {
        continue;
      }
      clearTimeout(entry.timer);
      this.pendingFileChoosers.delete(chooserId);
      void entry.fileChooser.setFiles([]).catch(() => void 0);
    }
  }
  #clearAllFileChoosers() {
    for (const [chooserId, entry] of [...this.pendingFileChoosers.entries()]) {
      clearTimeout(entry.timer);
      this.pendingFileChoosers.delete(chooserId);
      void entry.fileChooser.setFiles([]).catch(() => void 0);
    }
  }
  getPendingFileChooser(preferredTabId = this.activeTabId) {
    let fallback = null;
    for (const entry of this.pendingFileChoosers.values()) {
      const serialized = {
        id: entry.id,
        tabId: entry.tabId,
        multiple: entry.multiple,
        timestamp: entry.timestamp
      };
      if (entry.tabId === preferredTabId) {
        return serialized;
      }
      if (!fallback) {
        fallback = serialized;
      }
    }
    return fallback;
  }
  async stageUploadFile(chooserId, rawFilename, bytes) {
    const entry = this.pendingFileChoosers.get(chooserId);
    if (!entry) {
      throw new Error("File chooser not found or already closed.");
    }
    const safeChooserDir = sanitizeDownloadFilename(chooserId);
    const chooserDir = path2.resolve(this.resolveUploadsDir(), safeChooserDir);
    const uploadsRoot = path2.resolve(this.resolveUploadsDir());
    if (!chooserDir.startsWith(uploadsRoot + path2.sep)) {
      throw new Error("Invalid chooser identifier.");
    }
    await fs2.mkdir(chooserDir, { recursive: true });
    const safeName = sanitizeDownloadFilename(rawFilename);
    const dest = path2.resolve(chooserDir, safeName);
    if (!dest.startsWith(chooserDir + path2.sep)) {
      throw new Error("Invalid upload filename.");
    }
    await fs2.writeFile(dest, bytes);
    this.stagedUploadFiles.add(dest);
    entry.stagedPaths.push(dest);
    return dest;
  }
  async commitFileChooser(chooserId) {
    const entry = this.pendingFileChoosers.get(chooserId);
    if (!entry) {
      return false;
    }
    clearTimeout(entry.timer);
    this.pendingFileChoosers.delete(chooserId);
    const files = entry.stagedPaths.length > 0 ? [...entry.stagedPaths] : [];
    try {
      await entry.fileChooser.setFiles(files);
    } catch {
    }
    this.notifyPageUpdated(entry.tabId, "filechooser");
    return true;
  }
  async cancelFileChooser(chooserId) {
    const entry = this.pendingFileChoosers.get(chooserId);
    if (!entry) {
      return false;
    }
    clearTimeout(entry.timer);
    this.pendingFileChoosers.delete(chooserId);
    const staged = [...entry.stagedPaths];
    try {
      await entry.fileChooser.setFiles([]);
    } catch {
    }
    for (const filePath of staged) {
      this.stagedUploadFiles.delete(filePath);
      await fs2.unlink(filePath).catch(() => void 0);
    }
    this.notifyPageUpdated(entry.tabId, "filechooser-cancel");
    return true;
  }
  async #cleanupStagedUploads() {
    const files = [...this.stagedUploadFiles];
    this.stagedUploadFiles.clear();
    await Promise.all(files.map((filePath) => fs2.unlink(filePath).catch(() => void 0)));
  }
  async #resolveUniqueDownloadPath(downloadsDir, safeFilename) {
    const resolvedDir = path2.resolve(downloadsDir);
    const ext = path2.extname(safeFilename);
    const stem = ext ? safeFilename.slice(0, -ext.length) : safeFilename;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const candidate = attempt === 0 ? safeFilename : `${stem} (${attempt})${ext}`;
      const fullPath2 = path2.resolve(resolvedDir, candidate);
      if (!fullPath2.startsWith(resolvedDir + path2.sep)) {
        throw new Error("Unsafe download path.");
      }
      if (!await pathExists(fullPath2)) {
        return { filename: candidate, fullPath: fullPath2 };
      }
    }
    const fallbackName = `${stem}-${Date.now()}${ext}`;
    const fullPath = path2.resolve(resolvedDir, fallbackName);
    return { filename: fallbackName, fullPath };
  }
  #pruneDownloads() {
    const now = Date.now();
    const entries = [...this.downloads.entries()];
    while (entries.length > MAX_DOWNLOAD_HISTORY) {
      const [oldId, oldEntry] = entries.shift();
      this.downloads.delete(oldId);
      if (oldEntry.path) {
        void fs2.unlink(oldEntry.path).catch(() => void 0);
      }
    }
    for (const [id, entry] of [...this.downloads.entries()]) {
      if (entry.state !== "in_progress" && now - entry.timestamp > DOWNLOAD_RETENTION_MS) {
        this.downloads.delete(id);
        if (entry.path) {
          void fs2.unlink(entry.path).catch(() => void 0);
        }
      }
    }
  }
  async #handleDownload(tabId, download) {
    const id = `dl-${this.nextDownloadSeq++}`;
    const safeName = sanitizeDownloadFilename(download.suggestedFilename());
    const entry = {
      id,
      tabId,
      filename: safeName,
      path: "",
      state: "in_progress",
      size: 0,
      error: null,
      timestamp: Date.now()
    };
    this.downloads.set(id, entry);
    this.#pruneDownloads();
    try {
      const downloadsDir = this.resolveDownloadsDir();
      await fs2.mkdir(downloadsDir, { recursive: true });
      const { filename, fullPath } = await this.#resolveUniqueDownloadPath(downloadsDir, safeName);
      entry.filename = filename;
      entry.path = fullPath;
      await download.saveAs(fullPath);
      const stat = await fs2.stat(fullPath).catch(() => null);
      entry.size = stat?.size ?? 0;
      entry.state = "completed";
    } catch (err) {
      entry.state = "failed";
      entry.error = err instanceof Error ? err.message.split("\n")[0] : "Download failed";
    }
    this.notifyPageUpdated(tabId, "download");
  }
  listDownloads() {
    this.#pruneDownloads();
    return [...this.downloads.values()].sort((a, b) => b.timestamp - a.timestamp).map((entry) => ({
      id: entry.id,
      tabId: entry.tabId,
      filename: entry.filename,
      path: entry.path,
      state: entry.state,
      size: entry.size,
      error: entry.error,
      timestamp: entry.timestamp
    }));
  }
  getDownloadById(id) {
    return this.downloads.get(id) ?? null;
  }
  async clearDownloads() {
    for (const [id, entry] of [...this.downloads.entries()]) {
      if (entry.state === "in_progress") {
        continue;
      }
      this.downloads.delete(id);
      if (entry.path) {
        await fs2.unlink(entry.path).catch(() => void 0);
      }
    }
  }
  getPendingDialog(preferredTabId = this.activeTabId) {
    let fallback = null;
    for (const entry of this.pendingDialogs.values()) {
      const serialized = {
        id: entry.id,
        tabId: entry.tabId,
        type: entry.type,
        message: entry.message,
        defaultValue: entry.defaultValue
      };
      if (entry.tabId === preferredTabId) {
        return serialized;
      }
      if (!fallback) {
        fallback = serialized;
      }
    }
    return fallback;
  }
  async resolveDialog(dialogId, { accept = true, promptText } = {}) {
    const entry = this.pendingDialogs.get(dialogId);
    if (!entry) {
      return false;
    }
    clearTimeout(entry.timer);
    this.pendingDialogs.delete(dialogId);
    try {
      if (accept) {
        if (entry.type === "prompt") {
          await entry.dialog.accept(typeof promptText === "string" ? promptText : entry.defaultValue);
        } else {
          await entry.dialog.accept();
        }
      } else {
        await entry.dialog.dismiss();
      }
    } catch {
    }
    this.notifyPageUpdated(entry.tabId, "dialog");
    return true;
  }
  #registerPage(page, { createdByAgent, ownerSessionId }) {
    const existingId = this.pageToId.get(page);
    if (existingId && this.tabs.has(existingId)) {
      return this.tabs.get(existingId);
    }
    const id = `tab-${this.nextTabSeq++}`;
    const size = page.viewportSize() ?? this.resolveTargetViewportSize();
    const record = {
      id,
      page,
      viewport: {
        mode: this.#inferViewportMode(size.width, size.height),
        width: size.width,
        height: size.height
      },
      consoleProblems: [],
      createdByAgent: Boolean(createdByAgent),
      agentUnseen: false,
      ownerSessionId: ownerSessionId ?? null,
      openedAt: Date.now(),
      loading: false,
      navSeq: 0,
      lastError: null,
      cachedTitle: "",
      cachedUrl: page.url() || "about:blank",
      pendingAgentDialog: null
    };
    this.tabs.set(id, record);
    this.pageToId.set(page, id);
    page.on("console", (msg) => {
      const type = msg.type();
      if (type !== "warning" && type !== "error") {
        return;
      }
      const loc = msg.location();
      const source = loc?.url ? `${loc.url}${loc.lineNumber ? `:${loc.lineNumber}` : ""}` : "console";
      record.consoleProblems.push({
        level: type,
        message: msg.text().slice(0, 500),
        source: source.slice(0, 200)
      });
      if (record.consoleProblems.length > MAX_CONSOLE_PROBLEMS) {
        record.consoleProblems.shift();
      }
    });
    page.on("pageerror", (err) => {
      record.consoleProblems.push({
        level: "error",
        message: String(err?.message || err).slice(0, 500),
        source: "pageerror"
      });
      if (record.consoleProblems.length > MAX_CONSOLE_PROBLEMS) {
        record.consoleProblems.shift();
      }
    });
    page.on("dialog", (dialog) => {
      const agentPolicy = record.pendingAgentDialog;
      if (agentPolicy) {
        record.pendingAgentDialog = null;
        if (agentPolicy.accept) {
          void dialog.accept(agentPolicy.promptText).catch(() => void 0);
        } else {
          void dialog.dismiss().catch(() => void 0);
        }
        return;
      }
      const dialogId = `dlg-${this.nextDialogSeq++}`;
      const timer = setTimeout(() => {
        if (this.pendingDialogs.has(dialogId)) {
          this.pendingDialogs.delete(dialogId);
          void dialog.dismiss().catch(() => void 0);
          this.notifyPageUpdated(id, "dialog-timeout");
        }
      }, DIALOG_AUTO_DISMISS_MS);
      timer.unref?.();
      this.pendingDialogs.set(dialogId, {
        id: dialogId,
        tabId: id,
        type: dialog.type(),
        message: String(dialog.message() || "").slice(0, 500),
        defaultValue: String(dialog.defaultValue() || "").slice(0, 500),
        dialog,
        createdAt: Date.now(),
        timer
      });
      this.notifyPageUpdated(id, "dialog");
    });
    page.on("download", (download) => {
      void this.#handleDownload(id, download);
    });
    page.on("filechooser", (fileChooser) => {
      this.#clearFileChoosersForTab(id);
      const chooserId = `fc-${this.nextFileChooserSeq++}`;
      const timer = setTimeout(() => {
        if (this.pendingFileChoosers.has(chooserId)) {
          void this.cancelFileChooser(chooserId);
        }
      }, FILE_CHOOSER_AUTO_CANCEL_MS);
      timer.unref?.();
      this.pendingFileChoosers.set(chooserId, {
        id: chooserId,
        tabId: id,
        multiple: fileChooser.isMultiple(),
        fileChooser,
        stagedPaths: [],
        timestamp: Date.now(),
        timer
      });
      this.notifyPageUpdated(id, "filechooser");
    });
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) {
        record.lastError = null;
        record.cachedUrl = page.url() || record.cachedUrl;
        void this.#refreshTabMetadata(record);
        this.notifyPageUpdated(id, "framenavigated");
      }
    });
    page.on("domcontentloaded", () => {
      void this.#refreshTabMetadata(record);
      this.notifyPageUpdated(id, "domcontentloaded");
    });
    page.on("load", () => {
      record.loading = false;
      void this.#refreshTabMetadata(record);
      this.notifyPageUpdated(id, "load");
    });
    page.on("close", () => {
      this.#clearDialogsForTab(id);
      this.#clearFileChoosersForTab(id);
      const cdp = this.cdpSessions.get(id);
      if (cdp) {
        this.cdpSessions.delete(id);
        void cdp.detach().catch(() => void 0);
      }
      const nextActiveId = this.activeTabId === id ? this.#pickAdjacentTabId(id) : null;
      this.tabs.delete(id);
      if (this.activeTabId === id) {
        this.activeTabId = nextActiveId && this.tabs.has(nextActiveId) ? nextActiveId : null;
        const nextTab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
        if (nextTab && !nextTab.page.isClosed()) {
          nextTab.agentUnseen = false;
          void this.syncTabViewport(nextTab).catch(() => void 0);
          void nextTab.page.bringToFront().catch(() => void 0);
        }
        this.notifyActiveTabChanged();
      }
    });
    void this.#refreshTabMetadata(record);
    return record;
  }
  #inferViewportMode(width, height) {
    for (const [mode, preset] of Object.entries(VIEWPORT_PRESETS)) {
      if (preset.width === width && preset.height === height) {
        return mode;
      }
    }
    return "custom";
  }
  setActiveTab(tabId) {
    const record = this.tabs.get(tabId);
    if (!record) {
      return false;
    }
    const changed = this.activeTabId !== tabId;
    this.activeTabId = tabId;
    record.agentUnseen = false;
    if (!record.page.isClosed()) {
      void this.syncTabViewport(record).catch(() => void 0);
      void record.page.bringToFront().catch(() => void 0);
    }
    if (changed) {
      this.notifyActiveTabChanged();
    }
    return true;
  }
  async syncTabViewport(record) {
    if (!record || record.page.isClosed()) {
      return false;
    }
    if (this.shouldPreserveExternalViewport()) {
      return false;
    }
    const target = this.resolveTargetViewportSize();
    const current = this.getTabViewportSize(record);
    if (current && current.width === target.width && current.height === target.height && (this.mode !== "cdp" || record.viewportOverridden)) {
      return false;
    }
    await this.#applyTabViewportSize(record, target);
    return true;
  }
  async syncActiveTabViewport() {
    if (!this.activeTabId) {
      return false;
    }
    const active = this.tabs.get(this.activeTabId);
    if (!active) {
      return false;
    }
    return this.syncTabViewport(active);
  }
  async ensureActiveTab() {
    const context = await this.ensureContext();
    if (this.activeTabId && this.tabs.has(this.activeTabId)) {
      const active = this.tabs.get(this.activeTabId);
      if (active && !active.page.isClosed()) {
        return active;
      }
      this.tabs.delete(this.activeTabId);
      this.activeTabId = null;
    }
    for (const tab of this.tabs.values()) {
      if (!tab.page.isClosed()) {
        this.setActiveTab(tab.id);
        return tab;
      }
    }
    const page = await context.newPage();
    const record = this.#registerPage(page, { createdByAgent: false, ownerSessionId: null });
    this.setActiveTab(record.id);
    return record;
  }
  async createTab({ background = false, createdByAgent = false, ownerSessionId = null } = {}) {
    const context = await this.ensureContext();
    if (this.tabs.size >= this.config.maxTabs) {
      throw new Error(
        `Tab limit reached (${this.config.maxTabs}). Close unused tabs or increase OPENCHAMBER_CHROME_MAX_TABS.`
      );
    }
    if (background) {
      this.pendingBackgroundCount += 1;
    }
    let page;
    try {
      page = await context.newPage();
    } finally {
      if (background) {
        this.pendingBackgroundCount = Math.max(0, this.pendingBackgroundCount - 1);
      }
    }
    const record = this.#registerPage(page, { createdByAgent, ownerSessionId });
    record.createdByAgent = Boolean(createdByAgent);
    record.ownerSessionId = ownerSessionId ?? null;
    record.openedAt = Date.now();
    if (!this.shouldPreserveExternalViewport()) {
      const targetSize = this.resolveTargetViewportSize();
      await page.setViewportSize(targetSize).catch(() => void 0);
      record.viewportOverridden = true;
      record.viewport = {
        mode: this.#inferViewportMode(targetSize.width, targetSize.height),
        width: targetSize.width,
        height: targetSize.height
      };
    }
    if (!background || !this.activeTabId || !this.tabs.has(this.activeTabId)) {
      this.setActiveTab(record.id);
    } else if (createdByAgent) {
      record.agentUnseen = true;
    }
    return record;
  }
  getTab(tabId) {
    return this.tabs.get(tabId) ?? null;
  }
  async resolveTabForAction(tabId) {
    await this.ensureContext();
    if (tabId !== void 0) {
      const record = this.tabs.get(tabId);
      if (!record || record.page.isClosed()) {
        return { error: `Unknown tabId "${tabId}". Run browser.snapshot to see the current tabs.` };
      }
      return { tab: record };
    }
    const active = await this.ensureActiveTab();
    return { tab: active };
  }
  findMostRecentAgentTab(sessionId) {
    const candidates = [...this.tabs.values()].filter((tab) => tab.createdByAgent && !tab.page.isClosed());
    if (candidates.length === 0) {
      return null;
    }
    if (sessionId) {
      const owned = candidates.filter((tab) => tab.ownerSessionId === sessionId);
      if (owned.length > 0) {
        owned.sort((a, b) => b.openedAt - a.openedAt);
        return owned[0];
      }
      return null;
    }
    candidates.sort((a, b) => b.openedAt - a.openedAt);
    return candidates[0];
  }
  async closeTab(tabId) {
    const record = this.tabs.get(tabId);
    if (!record) {
      return false;
    }
    this.#clearDialogsForTab(tabId);
    this.#clearFileChoosersForTab(tabId);
    await this.detachCdpSession(tabId);
    const wasActive = this.activeTabId === tabId;
    const nextActiveId = wasActive ? this.#pickAdjacentTabId(tabId) : null;
    this.tabs.delete(tabId);
    if (wasActive) {
      this.activeTabId = nextActiveId && this.tabs.has(nextActiveId) ? nextActiveId : null;
    }
    try {
      await record.page.close();
    } catch {
    }
    if (wasActive) {
      const nextTab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
      if (nextTab && !nextTab.page.isClosed()) {
        nextTab.agentUnseen = false;
        await this.syncTabViewport(nextTab).catch(() => void 0);
        void nextTab.page.bringToFront().catch(() => void 0);
      }
      this.notifyActiveTabChanged();
    }
    return true;
  }
  async closeOtherTabs(keepTabId = this.activeTabId) {
    const targetKeepId = keepTabId && this.tabs.has(keepTabId) ? keepTabId : this.activeTabId;
    if (!targetKeepId) {
      return 0;
    }
    let closed = 0;
    for (const id of [...this.tabs.keys()]) {
      if (id === targetKeepId) {
        continue;
      }
      if (await this.closeTab(id)) {
        closed += 1;
      }
    }
    this.setActiveTab(targetKeepId);
    return closed;
  }
  #computeLogicalSurfaceSize(rawWidth, rawHeight) {
    return computeLogicalSurfaceSize(rawWidth, rawHeight, this.clientDpr);
  }
  async applyHostSurfaceResize(rawWidth, rawHeight) {
    this.hasHostSurfaceResize = true;
    this.rawHostSurfaceSize = { width: rawWidth, height: rawHeight };
    const dims = this.#computeLogicalSurfaceSize(rawWidth, rawHeight);
    this.hostSurfaceSize = dims;
    this.surfaceSize = dims;
    const tab = await this.ensureActiveTab();
    const current = tab.page.viewportSize() ?? tab.viewport;
    if (this.viewportMode === "auto" && !this.shouldPreserveExternalViewport()) {
      const target = applyZoomToViewport(dims, this.zoomPercent);
      const effective = this.getTabViewportSize(tab);
      if (effective && effective.width === target.width && effective.height === target.height && (this.mode !== "cdp" || tab.viewportOverridden)) {
        return { width: target.width, height: target.height, changed: false };
      }
      await this.#applyTabViewportSize(tab, target, this.#inferViewportMode(target.width, target.height));
      return { width: target.width, height: target.height, changed: true };
    }
    const activeDims = tab.page.viewportSize() ?? this.resolveTargetViewportSize();
    return {
      width: activeDims.width,
      height: activeDims.height,
      changed: false
    };
  }
  async applyPanelViewportHint(hintWidth, hintHeight, dpr) {
    let changed = false;
    if (dpr !== void 0) {
      const nextDpr = clampClientDpr(dpr);
      if (Math.abs(nextDpr - this.clientDpr) >= 0.05) {
        this.clientDpr = nextDpr;
        if (this.rawHostSurfaceSize) {
          const recomputed = this.#computeLogicalSurfaceSize(
            this.rawHostSurfaceSize.width,
            this.rawHostSurfaceSize.height
          );
          const prev = this.hostSurfaceSize;
          if (!prev || prev.width !== recomputed.width || prev.height !== recomputed.height) {
            this.hostSurfaceSize = recomputed;
            this.surfaceSize = recomputed;
            changed = true;
          }
        }
      }
    }
    if (!this.hasHostSurfaceResize && this.viewportMode === "auto") {
      const w = Number(hintWidth);
      if (Number.isFinite(w) && w >= 240) {
        const rawHeight = Number.isFinite(Number(hintHeight)) && Number(hintHeight) >= 240 ? Number(hintHeight) : w < 580 ? Math.round(w * 1.45) : Math.round(w * 0.65);
        const dims = normalizeSurfaceDimensions(w, rawHeight);
        if (!this.panelHintSize || Math.abs(this.panelHintSize.width - dims.width) >= 16 || Math.abs(this.panelHintSize.height - dims.height) >= 16) {
          this.panelHintSize = dims;
          this.surfaceSize = dims;
          changed = true;
        }
      }
    }
    if (!changed || this.viewportMode !== "auto" || this.shouldPreserveExternalViewport()) {
      return false;
    }
    if (!this.context) {
      return true;
    }
    const tab = await this.ensureActiveTab();
    const target = this.resolveTargetViewportSize();
    await this.#applyTabViewportSize(tab, target, this.#inferViewportMode(target.width, target.height)).catch(() => void 0);
    return true;
  }
  async setViewportMode(mode) {
    if (mode !== "auto" && mode !== "desktop" && mode !== "mobile") {
      throw new Error(`Unsupported viewport mode "${mode}".`);
    }
    this.viewportMode = mode;
    const tab = await this.ensureActiveTab();
    if (this.shouldPreserveExternalViewport()) {
      return this.#restoreExternalNativeViewport(tab);
    }
    const target = this.resolveTargetViewportSize();
    await this.#applyTabViewportSize(tab, target, mode === "auto" ? this.#inferViewportMode(target.width, target.height) : mode);
    return target;
  }
  async setZoomPercent(nextPercent) {
    const targetZoom = normalizeZoomPercent(nextPercent);
    const prevZoom = this.zoomPercent;
    this.zoomPercent = targetZoom;
    const tab = await this.ensureActiveTab();
    if (this.shouldPreserveExternalViewport()) {
      const restored = prevZoom !== 100 || tab.viewportOverridden ? await this.#restoreExternalNativeViewport(tab) : this.getTabViewportSize(tab);
      return { zoomPercent: this.zoomPercent, changed: prevZoom !== targetZoom, viewport: restored };
    }
    const target = this.resolveTargetViewportSize();
    const current = this.getTabViewportSize(tab);
    const viewportChanged = !current || current.width !== target.width || current.height !== target.height || this.mode === "cdp" && !tab.viewportOverridden;
    if (viewportChanged) {
      await this.#applyTabViewportSize(tab, target);
    }
    return {
      zoomPercent: this.zoomPercent,
      changed: prevZoom !== targetZoom || viewportChanged,
      viewport: target
    };
  }
  async setTabViewport(record, modeOrDims) {
    if (typeof modeOrDims === "string") {
      if (modeOrDims === "fill") {
        const size = this.resolveTargetViewportSize();
        await record.page.setViewportSize(size);
        record.viewport = { mode: "fill", width: null, height: null };
        return record.viewport;
      }
      const preset = VIEWPORT_PRESETS[modeOrDims];
      if (!preset) {
        throw new Error(`Unsupported viewport mode "${modeOrDims}".`);
      }
      await record.page.setViewportSize({ ...preset });
      record.viewport = { mode: modeOrDims, width: preset.width, height: preset.height };
      return record.viewport;
    }
    const dims = normalizeSurfaceDimensions(modeOrDims.width, modeOrDims.height);
    this.surfaceSize = dims;
    await record.page.setViewportSize(dims);
    record.viewport = {
      mode: this.#inferViewportMode(dims.width, dims.height),
      width: dims.width,
      height: dims.height
    };
    return record.viewport;
  }
  async navigateTab(record, targetUrl, timeoutMs = 15e3) {
    const seq = ++record.navSeq;
    record.loading = true;
    record.lastError = null;
    try {
      await record.page.goto(targetUrl, { waitUntil: "commit", timeout: timeoutMs });
      return { superseded: record.navSeq !== seq };
    } catch (err) {
      if (record.navSeq !== seq) {
        return { superseded: true };
      }
      record.loading = false;
      const msg = err instanceof Error ? err.message.split("\n")[0] : "Navigation failed";
      record.lastError = msg;
      throw err;
    }
  }
  async stopTabLoading(record) {
    record.navSeq += 1;
    record.loading = false;
    try {
      const cdp = await this.getOrCreateCdpSession(record);
      await cdp.send("Page.stopLoading");
    } catch {
    }
  }
  listTabsCached() {
    const result = [];
    for (const record of this.tabs.values()) {
      let url = record.cachedUrl || "about:blank";
      try {
        if (!record.page.isClosed()) {
          url = record.page.url() || url;
          record.cachedUrl = url;
        }
      } catch {
      }
      result.push({
        id: record.id,
        title: record.cachedTitle || "",
        url,
        active: record.id === this.activeTabId,
        loading: Boolean(record.loading),
        createdByAgent: Boolean(record.createdByAgent)
      });
    }
    return result;
  }
  async listTabs() {
    const result = [];
    for (const record of this.tabs.values()) {
      let title = record.cachedTitle || "";
      let url = record.cachedUrl || "about:blank";
      try {
        if (!record.page.isClosed()) {
          url = record.page.url() || "about:blank";
          record.cachedUrl = url;
          if (!title) {
            title = await record.page.title();
            record.cachedTitle = title;
          }
        }
      } catch {
      }
      result.push({
        id: record.id,
        title,
        url,
        active: record.id === this.activeTabId,
        loading: Boolean(record.loading),
        createdByAgent: Boolean(record.createdByAgent)
      });
    }
    return result;
  }
  #findUnseenAgentTab() {
    let newest = null;
    for (const record of this.tabs.values()) {
      if (record.createdByAgent && record.agentUnseen && record.id !== this.activeTabId && !record.page.isClosed()) {
        if (!newest || record.openedAt > newest.openedAt) {
          newest = record;
        }
      }
    }
    if (!newest) {
      return null;
    }
    return {
      id: newest.id,
      title: newest.cachedTitle || "",
      url: newest.cachedUrl || "about:blank"
    };
  }
  async getUiState(extra = {}) {
    const active = await this.ensureActiveTab();
    const tabs = this.listTabsCached();
    let canGoBack = false;
    let canGoForward = false;
    let url = active.cachedUrl || "about:blank";
    const title = active.cachedTitle || "";
    try {
      url = active.page.url() || url;
      active.cachedUrl = url;
      const cdp = await this.getOrCreateCdpSession(active);
      const history = await cdp.send("Page.getNavigationHistory");
      canGoBack = history.currentIndex > 0;
      canGoForward = history.currentIndex < history.entries.length - 1;
    } catch {
    }
    const size = this.getTabViewportSize(active);
    return {
      mode: this.mode,
      connected: Boolean(this.context),
      viewerUrl: this.config.viewerUrl || null,
      cdpTarget: this.config.cdpTarget || null,
      tabs,
      activeTabId: active.id,
      maxTabs: this.config.maxTabs,
      url,
      title,
      canGoBack,
      canGoForward,
      loading: Boolean(active.loading),
      lastError: active.lastError,
      viewportMode: this.viewportMode,
      zoomPercent: this.zoomPercent,
      viewport: { width: size.width, height: size.height },
      clientDpr: this.clientDpr,
      pendingDialog: this.getPendingDialog(active.id),
      pendingFileChooser: this.getPendingFileChooser(active.id),
      downloads: this.listDownloads(),
      unseenAgentTab: this.#findUnseenAgentTab(),
      gpuRequested: this.gpuRequested,
      gpuBackend: this.gpuBackend,
      gpuFallback: this.gpuFallback,
      display: this.activeDisplay || "headless",
      ...extra
    };
  }
  async close() {
    this.closing = true;
    this.#clearAllDialogs();
    this.#clearAllFileChoosers();
    for (const tabId of [...this.cdpSessions.keys()]) {
      await this.detachCdpSession(tabId);
    }
    const context = this.context;
    if (this.cdpContextPageHandler && context?.off) {
      context.off("page", this.cdpContextPageHandler);
    }
    if (this.cdpContextCloseHandler && context?.off) {
      context.off("close", this.cdpContextCloseHandler);
    }
    this.cdpContextPageHandler = null;
    this.cdpContextCloseHandler = null;
    this.cdpBrowser = null;
    this.context = null;
    this.tabs.clear();
    this.activeTabId = null;
    if (context && this.mode !== "cdp") {
      await context.close().catch(() => void 0);
    }
    await this.#cleanupStagedUploads();
    if (this.mode !== "cdp") {
      this.#stopXvfb();
    }
  }
};

// src/service/browser-actions.js
var MAX_SNAPSHOT_TEXT_CHARS = 16e3;
var MAX_SNAPSHOT_ELEMENTS = 150;
var MAX_SELECT_OPTIONS = 32;
var MAX_SELECT_OPTION_TEXT = 80;
var INSPECT_STYLE_PROPS = [
  "display",
  "position",
  "visibility",
  "opacity",
  "color",
  "backgroundColor",
  "fontSize",
  "fontFamily",
  "fontWeight",
  "lineHeight",
  "margin",
  "padding",
  "border",
  "borderRadius",
  "width",
  "height",
  "zIndex",
  "overflow",
  "flexDirection",
  "alignItems",
  "justifyContent",
  "gridTemplateColumns"
];
function ok(data) {
  return { ok: true, data };
}
function fail(error) {
  return { ok: false, error: String(error).slice(0, 1800) };
}
function formatError(err, fallback) {
  if (err instanceof Error && err.message) {
    return err.message.split("\n")[0];
  }
  return fallback;
}
function parseDialogPolicy(dialogParam) {
  if (!dialogParam) {
    return null;
  }
  if (dialogParam === "accept") {
    return { accept: true, promptText: void 0 };
  }
  if (dialogParam === "dismiss") {
    return { accept: false, promptText: void 0 };
  }
  if (typeof dialogParam === "object") {
    return {
      accept: dialogParam.accept !== false,
      promptText: typeof dialogParam.promptText === "string" ? dialogParam.promptText : void 0
    };
  }
  return null;
}
async function withAgentDialogPolicy(tab, dialogParam, fn) {
  const policy = parseDialogPolicy(dialogParam);
  if (!policy) {
    return fn();
  }
  tab.pendingAgentDialog = policy;
  try {
    return await fn();
  } finally {
    if (tab.pendingAgentDialog === policy) {
      tab.pendingAgentDialog = null;
    }
  }
}
async function handleBrowserAction(browserManager2, surfaceManager2, request) {
  const { action, parameters = {}, context = { directory: null, sessionId: null } } = request;
  try {
    switch (action) {
      case "browser.open":
        return await handleOpen(browserManager2, surfaceManager2, parameters, context);
      case "browser.snapshot":
        return await handleSnapshot(browserManager2, parameters);
      case "browser.click":
        return await handleClick(browserManager2, surfaceManager2, parameters);
      case "browser.type":
        return await handleType(browserManager2, surfaceManager2, parameters);
      case "browser.select":
        return await handleSelect(browserManager2, surfaceManager2, parameters);
      case "browser.scroll":
        return await handleScroll(browserManager2, surfaceManager2, parameters);
      case "browser.back":
        return await handleHistory(browserManager2, surfaceManager2, parameters, "back");
      case "browser.forward":
        return await handleHistory(browserManager2, surfaceManager2, parameters, "forward");
      case "browser.inspect":
        return await handleInspect(browserManager2, parameters);
      case "browser.capture":
        return await handleCapture(browserManager2, parameters);
      case "browser.resize":
        return await handleResize(browserManager2, surfaceManager2, parameters);
      case "browser.close":
        return await handleClose(browserManager2, parameters, context);
      default:
        return fail(`Unsupported browser action "${action}".`);
    }
  } catch (err) {
    return fail(formatError(err, `Browser action "${action}" failed.`));
  }
}
async function handleOpen(browserManager2, surfaceManager2, parameters, context) {
  let parsedUrl;
  try {
    parsedUrl = new URL(parameters.url);
  } catch {
    return fail(`Invalid URL "${parameters.url}". Provide an absolute http:// or https:// URL.`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return fail(`Unsupported URL scheme "${parsedUrl.protocol}". Only http:// and https:// URLs are allowed.`);
  }
  let tab;
  let openedNewTab = false;
  if (parameters.tabId !== void 0) {
    const resolved = await browserManager2.resolveTabForAction(parameters.tabId);
    if (resolved.error) {
      return fail(resolved.error);
    }
    tab = resolved.tab;
  } else {
    tab = await browserManager2.createTab({
      background: true,
      createdByAgent: true,
      ownerSessionId: context?.sessionId ?? null
    });
    openedNewTab = true;
  }
  try {
    return await withAgentDialogPolicy(tab, parameters.dialog, async () => {
      if (parameters.viewport) {
        await browserManager2.setTabViewport(tab, parameters.viewport);
      }
      await tab.page.goto(parsedUrl.toString(), {
        waitUntil: "domcontentloaded",
        timeout: 3e4
      });
      let settled = true;
      try {
        await tab.page.waitForLoadState("networkidle", { timeout: 3e3 });
      } catch {
        settled = false;
      }
      const title = await tab.page.title().catch(() => "");
      const url = tab.page.url() || parsedUrl.toString();
      if (tab.id === browserManager2.activeTabId) {
        surfaceManager2.notifyContentChanged();
      }
      const data = {
        url,
        title,
        opened: true,
        settled,
        viewport: { ...tab.viewport }
      };
      if (openedNewTab) {
        data.tabId = tab.id;
      }
      return ok(data);
    });
  } catch (err) {
    if (openedNewTab) {
      await browserManager2.closeTab(tab.id).catch(() => void 0);
    }
    return fail(`Failed to open ${parsedUrl.toString()}: ${formatError(err, "navigation failed")}`);
  }
}
async function handleSnapshot(browserManager2, parameters) {
  const resolved = await browserManager2.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;
  try {
    const snap = await tab.page.evaluate(
      ({ scopeSelector, maxTextChars, maxElements, maxOptions, maxOptionText }) => {
        const root = scopeSelector ? document.querySelector(scopeSelector) : document.body;
        if (scopeSelector && !root) {
          return { missingScope: true };
        }
        const targetRoot = root || document.documentElement;
        const cssEscape = (str) => {
          if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
            return CSS.escape(str);
          }
          return String(str).replace(/([^\w-])/g, "\\$1");
        };
        const isUnique = (selector) => {
          try {
            return document.querySelectorAll(selector).length === 1;
          } catch {
            return false;
          }
        };
        const buildSelector = (el) => {
          if (el.id) {
            const sel = `#${cssEscape(el.id)}`;
            if (isUnique(sel)) return sel;
          }
          const testId = el.getAttribute("data-testid");
          if (testId) {
            const sel = `[data-testid="${cssEscape(testId)}"]`;
            if (isUnique(sel)) return sel;
          }
          const name = el.getAttribute("name");
          if (name) {
            const sel = `${el.tagName.toLowerCase()}[name="${cssEscape(name)}"]`;
            if (isUnique(sel)) return sel;
          }
          const parts = [];
          let current = el;
          while (current && current.nodeType === 1 && current !== document.body && current !== document.documentElement) {
            const tag = current.tagName.toLowerCase();
            if (current.id) {
              const idSel = `#${cssEscape(current.id)}`;
              if (isUnique(idSel)) {
                parts.unshift(idSel);
                break;
              }
            }
            const parent = current.parentElement;
            if (!parent) {
              parts.unshift(tag);
              break;
            }
            const sameTagSiblings = Array.from(parent.children).filter((c) => c.tagName === current.tagName);
            if (sameTagSiblings.length === 1) {
              parts.unshift(tag);
            } else {
              const idx = sameTagSiblings.indexOf(current) + 1;
              parts.unshift(`${tag}:nth-of-type(${idx})`);
            }
            const candidate = parts.join(" > ");
            if (isUnique(candidate)) {
              return candidate;
            }
            current = parent;
          }
          return parts.join(" > ") || el.tagName.toLowerCase();
        };
        const SENSITIVE_AUTOCOMPLETE = /* @__PURE__ */ new Set([
          "current-password",
          "new-password",
          "one-time-code",
          "cc-number",
          "cc-csc"
        ]);
        const isSensitiveInput = (el) => {
          if (!el || el.nodeType !== 1) return false;
          if (el.tagName === "INPUT") {
            const type = (el.getAttribute("type") || "text").toLowerCase();
            if (type === "password") return true;
          }
          if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
            const ac = (el.getAttribute("autocomplete") || "").toLowerCase().trim();
            if (ac) {
              for (const token2 of ac.split(/\s+/)) {
                if (SENSITIVE_AUTOCOMPLETE.has(token2)) return true;
              }
            }
          }
          return false;
        };
        const getAccessibleLabel = (el) => {
          const ariaLabel = el.getAttribute("aria-label")?.trim();
          if (ariaLabel) return ariaLabel;
          const labelledBy = el.getAttribute("aria-labelledby");
          if (labelledBy) {
            const labelText = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim() || "").filter(Boolean).join(" ");
            if (labelText) return labelText;
          }
          if (el.id) {
            const labelEl = document.querySelector(`label[for="${cssEscape(el.id)}"]`);
            const labelText = labelEl?.textContent?.trim();
            if (labelText) return labelText;
          }
          const wrappingLabel = el.closest("label");
          if (wrappingLabel) {
            const clone = wrappingLabel.cloneNode(true);
            clone.querySelectorAll("input, select, textarea").forEach((n) => n.remove());
            const labelText = clone.textContent?.trim();
            if (labelText) return labelText;
          }
          const placeholder = el.getAttribute("placeholder")?.trim();
          if (placeholder) return placeholder;
          const title = el.getAttribute("title")?.trim();
          if (title) return title;
          const alt = el.getAttribute("alt")?.trim();
          if (alt) return alt;
          if (el.tagName === "INPUT" && !isSensitiveInput(el)) {
            const type = (el.getAttribute("type") || "text").toLowerCase();
            if (type === "button" || type === "submit" || type === "reset") {
              const val = el.value?.trim();
              if (val) return val;
            }
          }
          if (isSensitiveInput(el)) {
            return "";
          }
          const inner = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
          return inner.slice(0, 120);
        };
        const isVisible = (el) => {
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };
        const rawText = (targetRoot.innerText || targetRoot.textContent || "").replace(/\r\n/g, "\n").trim();
        const textTotalChars = rawText.length;
        const textTruncated = textTotalChars > maxTextChars;
        const text = textTruncated ? rawText.slice(0, maxTextChars) : rawText;
        const interactiveSelector = [
          "a[href]",
          "button",
          'input:not([type="hidden"])',
          "select",
          "textarea",
          '[role="button"]',
          '[role="link"]',
          '[role="checkbox"]',
          '[role="radio"]',
          '[role="tab"]',
          '[role="menuitem"]',
          '[role="combobox"]',
          '[role="switch"]',
          '[tabindex]:not([tabindex="-1"])'
        ].join(", ");
        const candidates = Array.from(targetRoot.querySelectorAll(interactiveSelector)).filter(isVisible);
        const interactiveElementsOnPage = candidates.length;
        const elementsTruncated = interactiveElementsOnPage > maxElements;
        const slice = candidates.slice(0, maxElements);
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const elements = slice.map((el) => {
          const rect = el.getBoundingClientRect();
          const inViewport = rect.bottom > 0 && rect.right > 0 && rect.top < vh && rect.left < vw;
          const tag = el.tagName.toLowerCase();
          const item = {
            selector: buildSelector(el),
            tag,
            bounds: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height)
            }
          };
          if (inViewport) item.inViewport = true;
          if (tag === "input" || tag === "button") {
            const typeAttr = el.getAttribute("type");
            if (typeAttr) item.type = typeAttr.toLowerCase();
          }
          const role = el.getAttribute("role");
          if (role) item.role = role;
          const label = getAccessibleLabel(el);
          if (label) {
            item.label = label;
          } else {
            item.missingAccessibleName = true;
          }
          if (el.disabled || el.getAttribute("aria-disabled") === "true") {
            item.disabled = true;
          }
          if (tag === "select") {
            item.multiple = Boolean(el.multiple);
            const allOptions = Array.from(el.options);
            let optionsTruncated = allOptions.length > maxOptions;
            const capped = allOptions.slice(0, maxOptions).map((opt) => {
              const rawOptLabel = (opt.label || opt.text || "").trim();
              const rawOptValue = opt.value ?? "";
              let optLabel = rawOptLabel;
              let optValue = rawOptValue;
              if (optLabel.length > maxOptionText) {
                optLabel = optLabel.slice(0, maxOptionText);
                optionsTruncated = true;
              }
              if (optValue.length > maxOptionText) {
                optValue = optValue.slice(0, maxOptionText);
                optionsTruncated = true;
              }
              return {
                label: optLabel,
                value: optValue,
                selected: Boolean(opt.selected),
                disabled: Boolean(opt.disabled)
              };
            });
            item.options = capped;
            if (optionsTruncated) {
              item.optionsTruncated = true;
            }
          }
          return item;
        });
        const scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
        const scrollHeight = Math.max(
          document.body?.scrollHeight || 0,
          document.documentElement?.scrollHeight || 0
        );
        const maxScrollY = Math.max(0, Math.round(scrollHeight - window.innerHeight));
        return {
          missingScope: false,
          scrollY,
          maxScrollY,
          text,
          textTruncated,
          textTotalChars,
          elements,
          elementsTruncated,
          interactiveElementsOnPage
        };
      },
      {
        scopeSelector: parameters.selector || null,
        maxTextChars: MAX_SNAPSHOT_TEXT_CHARS,
        maxElements: MAX_SNAPSHOT_ELEMENTS,
        maxOptions: MAX_SELECT_OPTIONS,
        maxOptionText: MAX_SELECT_OPTION_TEXT
      }
    );
    if (snap.missingScope) {
      return fail(`No element matches scope selector "${parameters.selector}".`);
    }
    const tabs = await browserManager2.listTabs();
    const data = {
      url: tab.page.url() || "about:blank",
      title: await tab.page.title().catch(() => ""),
      scope: parameters.selector || "body",
      scrollY: snap.scrollY,
      maxScrollY: snap.maxScrollY,
      text: snap.text,
      elements: snap.elements,
      viewport: { ...tab.viewport },
      tabs
    };
    if (snap.textTruncated) {
      data.textTruncated = true;
      data.textTotalChars = snap.textTotalChars;
    }
    if (snap.elementsTruncated) {
      data.elementsTruncated = true;
      data.interactiveElementsOnPage = snap.interactiveElementsOnPage;
    }
    if (tab.consoleProblems.length > 0) {
      data.consoleProblems = tab.consoleProblems.slice(-20);
    }
    return ok(data);
  } catch (err) {
    return fail(`Failed to snapshot page: ${formatError(err, "evaluation failed")}`);
  }
}
async function handleClick(browserManager2, surfaceManager2, parameters) {
  const resolved = await browserManager2.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;
  if (!parameters.selector && !parameters.text) {
    return fail('Provide either "selector" or "text" to click.');
  }
  try {
    let targetSelector = parameters.selector;
    let label = "";
    if (parameters.selector) {
      const locator = tab.page.locator(parameters.selector).first();
      const count = await tab.page.locator(parameters.selector).count();
      if (count === 0) {
        return fail(`No element matches "${parameters.selector}". Run browser.snapshot to inspect available selectors.`);
      }
      label = await locator.evaluate((el) => {
        const sensitiveAc = /* @__PURE__ */ new Set(["current-password", "new-password", "one-time-code", "cc-number", "cc-csc"]);
        const isSensitive = el.tagName === "INPUT" && (el.getAttribute("type") || "text").toLowerCase() === "password" || (el.tagName === "INPUT" || el.tagName === "TEXTAREA") && (el.getAttribute("autocomplete") || "").toLowerCase().split(/\s+/).some((tok) => sensitiveAc.has(tok));
        const safeValue = isSensitive ? "" : el.value || "";
        return (el.getAttribute("aria-label") || el.innerText || el.textContent || safeValue || el.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 120);
      }).catch(() => "");
      await withAgentDialogPolicy(tab, parameters.dialog, () => locator.click({ timeout: 1e4 }));
    } else {
      const wanted = parameters.text.trim();
      const found = await tab.page.evaluate((targetText) => {
        const cssEscape = (str) => typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(str) : String(str).replace(/([^\w-])/g, "\\$1");
        const isVisible = (el2) => {
          const style = window.getComputedStyle(el2);
          if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
            return false;
          }
          const rect = el2.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };
        const interactive = Array.from(
          document.querySelectorAll(
            'a[href], button, input[type="button"], input[type="submit"], input[type="reset"], [role="button"], [role="link"], [role="tab"], [role="menuitem"], label'
          )
        ).filter(isVisible);
        const labelOf = (el2) => (el2.getAttribute("aria-label") || el2.innerText || el2.textContent || el2.value || el2.getAttribute("title") || "").replace(/\s+/g, " ").trim();
        let matches = interactive.filter((el2) => labelOf(el2) === targetText);
        if (matches.length === 0) {
          const lower = targetText.toLowerCase();
          matches = interactive.filter((el2) => labelOf(el2).toLowerCase() === lower);
        }
        if (matches.length === 0) {
          return { status: "missing" };
        }
        const el = matches[0];
        let selector = "";
        if (el.id) {
          selector = `#${cssEscape(el.id)}`;
        } else {
          el.setAttribute("data-oc-click-target", "1");
          selector = '[data-oc-click-target="1"]';
        }
        return {
          status: "ok",
          selector,
          tempAttr: !el.id,
          label: labelOf(el).slice(0, 120)
        };
      }, wanted);
      if (found.status !== "ok") {
        return fail(`No visible interactive element matches text "${parameters.text}".`);
      }
      targetSelector = found.selector;
      label = found.label;
      try {
        await withAgentDialogPolicy(
          tab,
          parameters.dialog,
          () => tab.page.locator(found.selector).first().click({ timeout: 1e4 })
        );
      } finally {
        if (found.tempAttr) {
          await tab.page.evaluate(() => {
            document.querySelectorAll("[data-oc-click-target]").forEach((el) => el.removeAttribute("data-oc-click-target"));
          }).catch(() => void 0);
        }
      }
    }
    await tab.page.waitForLoadState("domcontentloaded", { timeout: 2e3 }).catch(() => void 0);
    if (tab.id === browserManager2.activeTabId) {
      surfaceManager2.notifyContentChanged();
    }
    return ok({
      clicked: targetSelector,
      label,
      url: tab.page.url() || "about:blank"
    });
  } catch (err) {
    return fail(`Failed to click: ${formatError(err, "click failed")}`);
  }
}
async function handleType(browserManager2, surfaceManager2, parameters) {
  const resolved = await browserManager2.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;
  try {
    const count = await tab.page.locator(parameters.selector).count();
    if (count === 0) {
      return fail(`No element matches "${parameters.selector}".`);
    }
    const locator = tab.page.locator(parameters.selector).first();
    await locator.fill(parameters.value, { timeout: 1e4 });
    if (parameters.submit) {
      await locator.press("Enter", { timeout: 5e3 });
      await tab.page.waitForLoadState("domcontentloaded", { timeout: 3e3 }).catch(() => void 0);
    }
    if (tab.id === browserManager2.activeTabId) {
      surfaceManager2.notifyContentChanged();
    }
    return ok({
      selector: parameters.selector,
      url: tab.page.url() || "about:blank"
    });
  } catch (err) {
    return fail(`Failed to type into "${parameters.selector}": ${formatError(err, "type failed")}`);
  }
}
async function handleSelect(browserManager2, surfaceManager2, parameters) {
  const resolved = await browserManager2.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;
  const byLabel = parameters.label !== void 0;
  const byValue = parameters.value !== void 0;
  if (byLabel === byValue) {
    return fail('Provide exactly one of "label" or "value" for browser.select.');
  }
  try {
    const check = await tab.page.evaluate(
      ({ selector, label, value }) => {
        const el = document.querySelector(selector);
        if (!el) {
          return { error: `No element matches "${selector}".` };
        }
        if (el.tagName.toLowerCase() !== "select") {
          return { error: `Element "${selector}" is <${el.tagName.toLowerCase()}>, not a native <select>.` };
        }
        if (el.multiple) {
          return { error: `Select "${selector}" allows multiple selections; browser.select only supports single-value <select> elements.` };
        }
        if (el.disabled) {
          return { error: `Select "${selector}" is disabled.` };
        }
        const options = Array.from(el.options).map((opt, index) => ({
          index,
          label: (opt.label || opt.text || "").trim(),
          value: opt.value,
          disabled: Boolean(opt.disabled || opt.parentElement?.tagName === "OPTGROUP" && opt.parentElement.disabled)
        }));
        const matches = label !== void 0 ? options.filter((opt) => opt.label === label) : options.filter((opt) => opt.value === value);
        if (matches.length === 0) {
          const criterion = label !== void 0 ? `label "${label}"` : `value "${value}"`;
          return { error: `No option in "${selector}" matches ${criterion}.` };
        }
        if (matches.length > 1) {
          const criterion = label !== void 0 ? `label "${label}"` : `value "${value}"`;
          return { error: `Multiple options in "${selector}" match ${criterion}; selection is ambiguous.` };
        }
        if (matches[0].disabled) {
          return { error: `The matching option "${matches[0].label}" in "${selector}" is disabled.` };
        }
        return { match: matches[0] };
      },
      {
        selector: parameters.selector,
        label: parameters.label,
        value: parameters.value
      }
    );
    if (check.error) {
      return fail(check.error);
    }
    await tab.page.locator(parameters.selector).first().selectOption({ index: check.match.index }, { timeout: 1e4 });
    if (tab.id === browserManager2.activeTabId) {
      surfaceManager2.notifyContentChanged();
    }
    return ok({
      selector: parameters.selector,
      label: check.match.label,
      value: check.match.value,
      url: tab.page.url() || "about:blank"
    });
  } catch (err) {
    return fail(`Failed to select option in "${parameters.selector}": ${formatError(err, "select failed")}`);
  }
}
async function handleScroll(browserManager2, surfaceManager2, parameters) {
  const resolved = await browserManager2.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;
  try {
    const result = await tab.page.evaluate(({ selector, direction }) => {
      if (selector) {
        const el = document.querySelector(selector);
        if (!el) {
          return { error: `No element matches "${selector}".` };
        }
        el.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" });
      } else {
        const dir = direction || "down";
        const step = Math.max(100, Math.round(window.innerHeight * 0.8));
        const scrollHeight2 = Math.max(
          document.body?.scrollHeight || 0,
          document.documentElement?.scrollHeight || 0
        );
        const maxY = Math.max(0, scrollHeight2 - window.innerHeight);
        if (dir === "top") {
          window.scrollTo(0, 0);
        } else if (dir === "bottom") {
          window.scrollTo(0, maxY);
        } else if (dir === "up") {
          window.scrollBy(0, -step);
        } else {
          window.scrollBy(0, step);
        }
      }
      const scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
      const scrollHeight = Math.max(
        document.body?.scrollHeight || 0,
        document.documentElement?.scrollHeight || 0
      );
      const maxScrollY = Math.max(0, Math.round(scrollHeight - window.innerHeight));
      return {
        scrollY,
        maxScrollY,
        atTop: scrollY <= 0,
        atBottom: scrollY >= maxScrollY - 1
      };
    }, {
      selector: parameters.selector || null,
      direction: parameters.direction || null
    });
    if (result.error) {
      return fail(result.error);
    }
    if (tab.id === browserManager2.activeTabId) {
      surfaceManager2.notifyContentChanged();
    }
    const data = {
      scrollY: result.scrollY,
      maxScrollY: result.maxScrollY,
      atTop: result.atTop,
      atBottom: result.atBottom
    };
    if (parameters.selector) {
      data.scrolledTo = parameters.selector;
    } else if (parameters.direction) {
      data.direction = parameters.direction;
    }
    return ok(data);
  } catch (err) {
    return fail(`Failed to scroll: ${formatError(err, "scroll failed")}`);
  }
}
async function handleHistory(browserManager2, surfaceManager2, parameters, direction) {
  const resolved = await browserManager2.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;
  try {
    if (direction === "back") {
      await tab.page.goBack({ waitUntil: "domcontentloaded", timeout: 15e3 });
    } else {
      await tab.page.goForward({ waitUntil: "domcontentloaded", timeout: 15e3 });
    }
    if (tab.id === browserManager2.activeTabId) {
      surfaceManager2.notifyContentChanged();
    }
    return ok({
      url: tab.page.url() || "about:blank",
      title: await tab.page.title().catch(() => "")
    });
  } catch (err) {
    return fail(`Failed to navigate ${direction}: ${formatError(err, "history navigation failed")}`);
  }
}
async function handleInspect(browserManager2, parameters) {
  const resolved = await browserManager2.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;
  try {
    const inspected = await tab.page.evaluate(({ selector, styleProps }) => {
      const el = document.querySelector(selector);
      if (!el) {
        return { error: `No element matches "${selector}".` };
      }
      const rect = el.getBoundingClientRect();
      const computed = window.getComputedStyle(el);
      const styles = {};
      for (const prop of styleProps) {
        styles[prop] = String(computed[prop] ?? "");
      }
      const sensitiveAc = /* @__PURE__ */ new Set(["current-password", "new-password", "one-time-code", "cc-number", "cc-csc"]);
      const isSensitive = el.tagName === "INPUT" && (el.getAttribute("type") || "text").toLowerCase() === "password" || (el.tagName === "INPUT" || el.tagName === "TEXTAREA") && (el.getAttribute("autocomplete") || "").toLowerCase().split(/\s+/).some((tok) => sensitiveAc.has(tok));
      const safeValue = isSensitive ? "" : el.value || "";
      const label = (el.getAttribute("aria-label") || el.innerText || el.textContent || safeValue || el.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 120);
      const inViewport = rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth;
      return {
        selector,
        tag: el.tagName.toLowerCase(),
        label,
        bounds: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        },
        inViewport,
        styles
      };
    }, {
      selector: parameters.selector,
      styleProps: INSPECT_STYLE_PROPS
    });
    if (inspected.error) {
      return fail(inspected.error);
    }
    return ok(inspected);
  } catch (err) {
    return fail(`Failed to inspect "${parameters.selector}": ${formatError(err, "inspect failed")}`);
  }
}
async function handleCapture(browserManager2, parameters) {
  const resolved = await browserManager2.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;
  try {
    const buffer = await tab.page.screenshot({ type: "png", timeout: 15e3 });
    const size = tab.page.viewportSize() ?? browserManager2.surfaceSize;
    return ok({
      base64: buffer.toString("base64"),
      mime: "image/png",
      width: size.width,
      height: size.height,
      url: tab.page.url() || "about:blank",
      title: await tab.page.title().catch(() => ""),
      viewport: { ...tab.viewport }
    });
  } catch (err) {
    return fail(`Failed to capture screenshot: ${formatError(err, "capture failed")}`);
  }
}
async function handleResize(browserManager2, surfaceManager2, parameters) {
  const resolved = await browserManager2.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;
  try {
    const viewport = await browserManager2.setTabViewport(tab, parameters.viewport);
    if (tab.id === browserManager2.activeTabId) {
      await surfaceManager2.handleViewportChanged();
    }
    return ok({ viewport: { ...viewport } });
  } catch (err) {
    return fail(`Failed to resize viewport: ${formatError(err, "resize failed")}`);
  }
}
async function handleClose(browserManager2, parameters, context) {
  await browserManager2.ensureContext();
  let target;
  if (parameters.tabId !== void 0) {
    target = browserManager2.getTab(parameters.tabId);
    if (!target) {
      return fail(`Unknown tabId "${parameters.tabId}".`);
    }
    if (!target.createdByAgent) {
      return fail(`Tab "${parameters.tabId}" was not opened by an agent and cannot be closed with browser.close.`);
    }
  } else {
    target = browserManager2.findMostRecentAgentTab(context?.sessionId ?? null);
    if (!target) {
      return fail("No agent-opened tab is available to close.");
    }
  }
  await browserManager2.closeTab(target.id);
  return ok({
    closed: true,
    tabId: target.id
  });
}

// src/service/surface.js
var IDLE_NO_VIEWER_MS = 8e3;
var IDLE_CHECK_INTERVAL_MS = 1500;
var POINTER_MOVE_THROTTLE_MS = 16;
var FRAME_HISTORY_MAX = 200;
var MULTI_CLICK_WINDOW_MS = 400;
var MULTI_CLICK_MAX_DIST_PX = 6;
var SCROLL_DRAG_THRESHOLD_PX = 6;
var TAB_SWITCH_STALE_GUARD_MS = 1500;
var StaleInputError = class extends Error {
  constructor(message = "Input targets an outdated frame.") {
    super(message);
    this.name = "StaleInputError";
    this.statusCode = 409;
  }
};
function mapFrameCoords(x, y, frameSize, viewportSize) {
  const vw = Math.max(1, Math.round(viewportSize?.width || 1));
  const vh = Math.max(1, Math.round(viewportSize?.height || 1));
  const fw = frameSize?.width > 0 ? frameSize.width : vw;
  const fh = frameSize?.height > 0 ? frameSize.height : vh;
  const scaleX = vw / fw;
  const scaleY = vh / fh;
  return {
    x: Math.max(0, Math.min(vw, Math.round(x * scaleX))),
    y: Math.max(0, Math.min(vh, Math.round(y * scaleY)))
  };
}
function checkFrameSeqStaleness({
  frameSeq,
  activeTabId,
  viewportGen,
  currentEpochFirstSeq,
  frameHistory,
  latestFrame = null,
  lastTabSwitchAt = 0,
  now = Date.now(),
  tabSwitchGuardMs = TAB_SWITCH_STALE_GUARD_MS
}) {
  if (!Number.isInteger(frameSeq) || frameSeq <= 0) {
    return { frameMeta: latestFrame, needsRefreshFrame: false };
  }
  const inTabSwitchGuard = lastTabSwitchAt > 0 && now - lastTabSwitchAt <= tabSwitchGuardMs;
  const meta = frameHistory?.get(frameSeq);
  if (meta) {
    if (meta.tabId !== activeTabId) {
      if (inTabSwitchGuard) {
        throw new StaleInputError("Input targets a frame from a previous tab.");
      }
      return { frameMeta: latestFrame || meta, needsRefreshFrame: true };
    }
    if (meta.viewportGen !== viewportGen) {
      return { frameMeta: latestFrame || meta, needsRefreshFrame: true };
    }
    return { frameMeta: meta, needsRefreshFrame: false };
  }
  const isBeforeCurrentEpoch = currentEpochFirstSeq === 0 || frameSeq < currentEpochFirstSeq;
  if (inTabSwitchGuard && isBeforeCurrentEpoch) {
    throw new StaleInputError("Input targets an outdated frame during tab switch.");
  }
  return { frameMeta: latestFrame, needsRefreshFrame: isBeforeCurrentEpoch };
}
var QUALITY_PRESETS = {
  smooth: { jpegQuality: 52, everyNthFrame: 1, maxEdge: 960 },
  hd: { jpegQuality: 82, everyNthFrame: 1, maxEdge: 1600 }
};
function computeScreencastBounds(viewportWidth, viewportHeight, maxEdge) {
  const vw = Math.max(1, Math.round(Number(viewportWidth) || 1));
  const vh = Math.max(1, Math.round(Number(viewportHeight) || 1));
  const limit = Math.round(Number(maxEdge) || 0);
  if (limit <= 0 || Math.max(vw, vh) <= limit) {
    return { maxWidth: vw, maxHeight: vh };
  }
  const scale = limit / Math.max(vw, vh);
  return {
    maxWidth: Math.max(1, Math.round(vw * scale)),
    maxHeight: Math.max(1, Math.round(vh * scale))
  };
}
var MOUSE_BUTTON_MAP = {
  0: "left",
  1: "middle",
  2: "right",
  3: "back",
  4: "forward"
};
var KEY_CODE_FALLBACK = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Shift: 16,
  Control: 17,
  Alt: 18,
  Pause: 19,
  CapsLock: 20,
  Escape: 27,
  " ": 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Insert: 45,
  Delete: 46,
  Meta: 91,
  F1: 112,
  F2: 113,
  F3: 114,
  F4: 115,
  F5: 116,
  F6: 117,
  F7: 118,
  F8: 119,
  F9: 120,
  F10: 121,
  F11: 122,
  F12: 123
};
function toModifierBitmask(modifiers) {
  let mask = 0;
  if (modifiers.alt) mask |= 1;
  if (modifiers.ctrl) mask |= 2;
  if (modifiers.meta) mask |= 4;
  if (modifiers.shift) mask |= 8;
  return mask;
}
function resolveKeyCode(event) {
  if (typeof event.keyCode === "number" && Number.isInteger(event.keyCode)) {
    return event.keyCode;
  }
  if (event.key in KEY_CODE_FALLBACK) {
    return KEY_CODE_FALLBACK[event.key];
  }
  if (event.key.length === 1) {
    return event.key.toUpperCase().charCodeAt(0);
  }
  return 0;
}
function resolveEditCommands(event) {
  const hasPrimary = event.modifiers.ctrl || event.modifiers.meta;
  if (!hasPrimary || event.modifiers.alt) {
    return void 0;
  }
  const lower = event.key.toLowerCase();
  if (lower === "c") return ["copy"];
  if (lower === "a") return ["selectAll"];
  if (lower === "x") return ["cut"];
  if (lower === "z") return event.modifiers.shift ? ["redo"] : ["undo"];
  return void 0;
}
function sanitizeHeaderTitle(title) {
  if (!title) return "";
  return String(title).replace(/[^\x20-\x7E]/g, "").trim().slice(0, SURFACE_TITLE_MAX);
}
function readJpegDimensions(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 255 || buf[1] !== 216) {
    return null;
  }
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 255) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    offset += 2;
    if (marker === 216 || marker === 1 || marker >= 208 && marker <= 215) {
      continue;
    }
    if (marker === 217 || marker === 218) {
      break;
    }
    if (offset + 2 > buf.length) {
      break;
    }
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) {
      break;
    }
    if (marker >= 192 && marker <= 195 || marker >= 197 && marker <= 199 || marker >= 201 && marker <= 203 || marker >= 205 && marker <= 207) {
      if (offset + 7 <= buf.length) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        if (width > 0 && height > 0) {
          return { width, height };
        }
      }
      break;
    }
    offset += segLen;
  }
  return null;
}
function modifiersEqual(a, b) {
  return Boolean(a?.alt) === Boolean(b?.alt) && Boolean(a?.ctrl) === Boolean(b?.ctrl) && Boolean(a?.meta) === Boolean(b?.meta) && Boolean(a?.shift) === Boolean(b?.shift);
}
function coalesceInputEvents(events, lastMoveSentAt) {
  const out = [];
  let moveTimestamp = lastMoveSentAt;
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev.type === "pointer" && ev.action === "move") {
      let lastMove = ev;
      while (i + 1 < events.length && events[i + 1].type === "pointer" && events[i + 1].action === "move") {
        i += 1;
        lastMove = events[i];
      }
      const nextEvent = events[i + 1];
      const now = Date.now();
      const mustKeep = Boolean(nextEvent) || lastMove.buttons !== 0 || now - moveTimestamp >= POINTER_MOVE_THROTTLE_MS;
      if (mustKeep) {
        out.push(lastMove);
        moveTimestamp = now;
      }
      continue;
    }
    if (ev.type === "wheel") {
      let deltaX = ev.deltaX;
      let deltaY = ev.deltaY;
      let lastWheel = ev;
      while (i + 1 < events.length && events[i + 1].type === "wheel" && modifiersEqual(events[i + 1].modifiers, ev.modifiers)) {
        i += 1;
        lastWheel = events[i];
        deltaX += lastWheel.deltaX;
        deltaY += lastWheel.deltaY;
      }
      out.push({
        ...lastWheel,
        deltaX,
        deltaY
      });
      continue;
    }
    out.push(ev);
  }
  return { events: out, lastMoveSentAt: moveTimestamp };
}
var SurfaceManager = class {
  constructor(browserManager2) {
    this.browserManager = browserManager2;
    this.cdp = null;
    this.attachedTabId = null;
    this.screencastListener = null;
    this.screencastRunning = false;
    this.qualityMode = "smooth";
    this.inputMode = "drag";
    this.frameSeq = 0;
    this.viewportGen = 0;
    this.currentEpochFirstSeq = 0;
    this.lastTabSwitchAt = 0;
    this.frameHistory = /* @__PURE__ */ new Map();
    this.latestFrame = null;
    this.waiters = /* @__PURE__ */ new Set();
    this.activePolls = 0;
    this.lastPollAt = 0;
    this.lastActivityAt = 0;
    this.lastMoveSentAt = 0;
    this.lastClick = { time: 0, x: 0, y: 0, button: -1, count: 0 };
    this.scrollDrag = null;
    this.agentActiveCount = 0;
    this.controlState = { controller: "none", viewer: void 0 };
    this.captureInFlight = false;
    this.capturePending = false;
    this.idleTimer = setInterval(() => {
      void this.#checkIdleStop();
    }, IDLE_CHECK_INTERVAL_MS);
    this.idleTimer.unref?.();
    this.browserManager.onActiveTabChange(() => {
      void this.#handleActiveTabChanged();
    });
    this.browserManager.onPageUpdate(() => {
      this.notifyContentChanged();
    });
    this.browserManager.onContextReset(() => {
      this.cdp = null;
      this.attachedTabId = null;
      this.screencastListener = null;
      this.screencastRunning = false;
      this.latestFrame = null;
      this.viewportGen += 1;
      this.currentEpochFirstSeq = 0;
      this.scrollDrag = null;
    });
  }
  getQualityMode() {
    return this.qualityMode;
  }
  getInputMode() {
    return this.inputMode;
  }
  setInputMode(mode) {
    if (mode !== "drag" && mode !== "scroll") {
      throw new Error(`Unsupported input mode "${mode}". Expected "drag" or "scroll".`);
    }
    this.inputMode = mode;
    this.scrollDrag = null;
    return this.inputMode;
  }
  async setQualityMode(mode) {
    if (!(mode in QUALITY_PRESETS)) {
      throw new Error(`Unsupported quality mode "${mode}". Expected "smooth" or "hd".`);
    }
    if (this.qualityMode === mode) {
      return this.qualityMode;
    }
    this.qualityMode = mode;
    this.markActivity();
    if (this.screencastRunning) {
      await this.#stopScreencast();
      if (this.#hasActiveViewers()) {
        const tab = await this.browserManager.ensureActiveTab();
        await this.#startScreencast(tab);
      }
    }
    if (this.#hasActiveViewers()) {
      await this.captureImmediateFrame().catch(() => void 0);
    }
    return this.qualityMode;
  }
  #hasActiveViewers() {
    return this.activePolls > 0 || Date.now() - this.lastPollAt < IDLE_NO_VIEWER_MS;
  }
  markActivity() {
    this.lastActivityAt = Date.now();
  }
  setAgentActive(active) {
    this.agentActiveCount = Math.max(0, this.agentActiveCount + (active ? 1 : -1));
    if (active) {
      this.markActivity();
    }
  }
  isAgentActive() {
    return this.agentActiveCount > 0;
  }
  setControl(notice) {
    this.controlState = {
      controller: notice.controller,
      viewer: notice.viewer
    };
    if (notice.controller !== "none") {
      this.markActivity();
    }
  }
  notifyContentChanged() {
    this.markActivity();
    if (!this.#hasActiveViewers()) {
      return;
    }
    if (this.captureInFlight) {
      this.capturePending = true;
      return;
    }
    this.captureInFlight = true;
    void (async () => {
      try {
        const tab = await this.browserManager.ensureActiveTab();
        if (!this.screencastRunning) {
          await this.#startScreencast(tab).catch(() => void 0);
        }
        await this.captureImmediateFrame();
      } catch {
      } finally {
        this.captureInFlight = false;
        if (this.capturePending) {
          this.capturePending = false;
          this.notifyContentChanged();
        }
      }
    })();
  }
  async handleViewportChanged() {
    this.viewportGen += 1;
    this.currentEpochFirstSeq = 0;
    this.latestFrame = null;
    this.scrollDrag = null;
    this.markActivity();
    if (this.screencastRunning) {
      await this.#stopScreencast();
      if (this.#hasActiveViewers()) {
        const tab = await this.browserManager.ensureActiveTab();
        await this.#startScreencast(tab);
      }
    }
    if (this.#hasActiveViewers()) {
      await this.captureImmediateFrame().catch(() => void 0);
    }
  }
  async #handleActiveTabChanged() {
    this.viewportGen += 1;
    this.currentEpochFirstSeq = 0;
    this.lastTabSwitchAt = Date.now();
    this.latestFrame = null;
    this.scrollDrag = null;
    this.markActivity();
    await this.#unbindScreencastCdp();
    await this.browserManager.syncActiveTabViewport().catch(() => void 0);
    if (!this.#hasActiveViewers()) {
      return;
    }
    try {
      const tab = await this.browserManager.ensureActiveTab();
      await this.#startScreencast(tab);
      await this.captureImmediateFrame();
    } catch {
    }
  }
  async #ensureCdp(tab) {
    const cdp = await this.browserManager.getOrCreateCdpSession(tab);
    if (this.cdp === cdp && this.attachedTabId === tab.id) {
      return cdp;
    }
    await this.#unbindScreencastCdp();
    this.cdp = cdp;
    this.attachedTabId = tab.id;
    const listener = (event) => {
      if (this.cdp !== cdp) {
        return;
      }
      void cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => void 0);
      const bytes = Buffer.from(event.data, "base64");
      if (bytes.length === 0) {
        return;
      }
      if (this.browserManager.shouldPreserveExternalViewport() && Number(event.metadata?.deviceWidth) > 0 && Number(event.metadata?.deviceHeight) > 0) {
        tab.nativeViewport = {
          width: Math.round(event.metadata.deviceWidth),
          height: Math.round(event.metadata.deviceHeight)
        };
      }
      const size = this.browserManager.getTabViewportSize(tab);
      const jpegDims = readJpegDimensions(bytes);
      const width = Math.max(1, Math.round(jpegDims?.width || event.metadata?.deviceWidth || size.width));
      const height = Math.max(1, Math.round(jpegDims?.height || event.metadata?.deviceHeight || size.height));
      void this.#publishFrame(tab, bytes, width, height);
    };
    this.screencastListener = listener;
    cdp.on("Page.screencastFrame", listener);
    cdp.once("close", () => {
      if (this.cdp === cdp) {
        this.cdp = null;
        this.attachedTabId = null;
        this.screencastListener = null;
        this.screencastRunning = false;
      }
    });
    return cdp;
  }
  #publishFrame(tab, bytes, width, height) {
    if (tab.id !== this.browserManager.activeTabId) {
      return null;
    }
    const title = tab.cachedTitle || "";
    const seq = ++this.frameSeq;
    const viewportGen = this.viewportGen;
    if (this.currentEpochFirstSeq === 0) {
      this.currentEpochFirstSeq = seq;
    }
    const frame = {
      seq,
      tabId: tab.id,
      viewportGen,
      bytes,
      mime: "image/jpeg",
      width,
      height,
      title,
      agentActive: this.isAgentActive()
    };
    this.latestFrame = frame;
    this.frameHistory.set(seq, {
      seq,
      tabId: tab.id,
      viewportGen,
      width,
      height
    });
    if (this.frameHistory.size > FRAME_HISTORY_MAX) {
      const oldestKey = this.frameHistory.keys().next().value;
      if (oldestKey !== void 0) {
        this.frameHistory.delete(oldestKey);
      }
    }
    for (const waiter of [...this.waiters]) {
      if (frame.seq > waiter.after) {
        this.waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(frame);
      }
    }
    return frame;
  }
  async #startScreencast(tab) {
    const cdp = await this.#ensureCdp(tab);
    if (this.screencastRunning && this.attachedTabId === tab.id) {
      return;
    }
    const size = this.browserManager.getTabViewportSize(tab);
    const preset = QUALITY_PRESETS[this.qualityMode] ?? QUALITY_PRESETS.smooth;
    const bounds = computeScreencastBounds(size.width, size.height, preset.maxEdge);
    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: preset.jpegQuality,
      maxWidth: bounds.maxWidth,
      maxHeight: bounds.maxHeight,
      everyNthFrame: preset.everyNthFrame
    });
    this.screencastRunning = true;
  }
  async #stopScreencast() {
    if (!this.cdp || !this.screencastRunning) {
      this.screencastRunning = false;
      return;
    }
    this.screencastRunning = false;
    await this.cdp.send("Page.stopScreencast").catch(() => void 0);
  }
  async #unbindScreencastCdp() {
    const cdp = this.cdp;
    const listener = this.screencastListener;
    this.cdp = null;
    this.attachedTabId = null;
    this.screencastListener = null;
    const wasRunning = this.screencastRunning;
    this.screencastRunning = false;
    if (cdp) {
      if (listener) {
        cdp.off("Page.screencastFrame", listener);
      }
      if (wasRunning) {
        await cdp.send("Page.stopScreencast").catch(() => void 0);
      }
    }
  }
  async #checkIdleStop() {
    if (!this.screencastRunning) {
      return;
    }
    const noViewers = this.activePolls === 0 && Date.now() - this.lastPollAt > IDLE_NO_VIEWER_MS;
    if (noViewers) {
      await this.#stopScreencast();
    }
  }
  async captureImmediateFrame() {
    const tab = await this.browserManager.ensureActiveTab();
    const cdp = await this.#ensureCdp(tab);
    const preset = QUALITY_PRESETS[this.qualityMode] ?? QUALITY_PRESETS.smooth;
    const size = this.browserManager.getTabViewportSize(tab);
    const result = await cdp.send("Page.captureScreenshot", {
      format: "jpeg",
      quality: preset.jpegQuality
    });
    if (tab.id !== this.browserManager.activeTabId) {
      return null;
    }
    const bytes = Buffer.from(result.data, "base64");
    if (bytes.length === 0) {
      return null;
    }
    const jpegDims = readJpegDimensions(bytes);
    const width = Math.max(1, Math.round(jpegDims?.width || size.width));
    const height = Math.max(1, Math.round(jpegDims?.height || size.height));
    return this.#publishFrame(tab, bytes, width, height);
  }
  async getFrame({ after = 0, waitMs = SURFACE_FRAME_WAIT_MS, req }) {
    const clampedWait = Math.max(0, Math.min(SURFACE_FRAME_WAIT_MS, Number.isFinite(waitMs) ? waitMs : SURFACE_FRAME_WAIT_MS));
    this.activePolls += 1;
    this.lastPollAt = Date.now();
    try {
      const tab = await this.browserManager.ensureActiveTab();
      if (!this.screencastRunning || this.attachedTabId !== tab.id) {
        await this.#startScreencast(tab);
      }
      if (this.latestFrame && this.latestFrame.seq > after && this.latestFrame.tabId === tab.id) {
        return {
          ...this.latestFrame,
          agentActive: this.isAgentActive()
        };
      }
      if (after === 0) {
        const immediate = await this.captureImmediateFrame();
        if (immediate) {
          return {
            ...immediate,
            agentActive: this.isAgentActive()
          };
        }
      }
      if (clampedWait === 0) {
        return null;
      }
      return await new Promise((resolve) => {
        const waiter = {
          after,
          resolve,
          timer: null
        };
        const cleanup = () => {
          this.waiters.delete(waiter);
          clearTimeout(waiter.timer);
          req?.off?.("close", onAbort);
        };
        const onAbort = () => {
          cleanup();
          resolve(null);
        };
        waiter.timer = setTimeout(() => {
          cleanup();
          resolve(null);
        }, clampedWait);
        req?.once?.("close", onAbort);
        this.waiters.add(waiter);
      });
    } catch (err) {
      if (isTargetClosedError(err)) {
        return null;
      }
      throw err;
    } finally {
      this.activePolls = Math.max(0, this.activePolls - 1);
      this.lastPollAt = Date.now();
    }
  }
  #resolveInputFrame(frameSeq, activeTabId) {
    return checkFrameSeqStaleness({
      frameSeq,
      activeTabId,
      viewportGen: this.viewportGen,
      currentEpochFirstSeq: this.currentEpochFirstSeq,
      frameHistory: this.frameHistory,
      latestFrame: this.latestFrame,
      lastTabSwitchAt: this.lastTabSwitchAt
    });
  }
  #nextClickCount(x, y, button) {
    const now = Date.now();
    const prev = this.lastClick;
    const isConsecutive = prev.button === button && now - prev.time <= MULTI_CLICK_WINDOW_MS && Math.hypot(x - prev.x, y - prev.y) <= MULTI_CLICK_MAX_DIST_PX;
    const count = isConsecutive ? Math.min(3, prev.count + 1) : 1;
    this.lastClick = { time: now, x, y, button, count };
    return count;
  }
  async dispatchInput(batch, { frameSeq = null } = {}) {
    this.markActivity();
    const tab = await this.browserManager.ensureActiveTab();
    let resolved;
    try {
      resolved = this.#resolveInputFrame(frameSeq, tab.id);
    } catch (err) {
      if (err instanceof StaleInputError) {
        void this.captureImmediateFrame().catch(() => void 0);
      }
      throw err;
    }
    const { frameMeta, needsRefreshFrame } = resolved;
    if (needsRefreshFrame) {
      void this.captureImmediateFrame().catch(() => void 0);
    }
    const cdp = await this.#ensureCdp(tab);
    if (this.#hasActiveViewers() && !this.screencastRunning) {
      void this.#startScreencast(tab).catch(() => void 0);
    }
    const viewport = this.browserManager.getTabViewportSize(tab);
    const frameSize = {
      width: frameMeta?.width || viewport.width,
      height: frameMeta?.height || viewport.height
    };
    const toCssCoords = (x, y) => mapFrameCoords(x, y, frameSize, viewport);
    const { events, lastMoveSentAt } = coalesceInputEvents(batch.events, this.lastMoveSentAt);
    this.lastMoveSentAt = lastMoveSentAt;
    for (const event of events) {
      try {
        if (event.type === "pointer") {
          const { x: cssX, y: cssY } = toCssCoords(event.x, event.y);
          const modifiers = toModifierBitmask(event.modifiers);
          if (this.inputMode === "scroll") {
            if (event.action === "down" && event.button === 0) {
              this.scrollDrag = {
                active: true,
                startX: cssX,
                startY: cssY,
                lastX: cssX,
                lastY: cssY,
                scrolled: false,
                button: event.button,
                buttons: event.buttons,
                modifiers
              };
              continue;
            }
            if (event.action === "move" && this.scrollDrag?.active) {
              const dist = Math.hypot(cssX - this.scrollDrag.startX, cssY - this.scrollDrag.startY);
              if (dist > SCROLL_DRAG_THRESHOLD_PX) {
                this.scrollDrag.scrolled = true;
              }
              if (this.scrollDrag.scrolled) {
                const deltaX = this.scrollDrag.lastX - cssX;
                const deltaY = this.scrollDrag.lastY - cssY;
                this.scrollDrag.lastX = cssX;
                this.scrollDrag.lastY = cssY;
                if (deltaX !== 0 || deltaY !== 0) {
                  await cdp.send("Input.dispatchMouseEvent", {
                    type: "mouseWheel",
                    x: cssX,
                    y: cssY,
                    deltaX,
                    deltaY,
                    modifiers
                  });
                }
              }
              continue;
            }
            if (event.action === "up" && this.scrollDrag?.active) {
              const drag = this.scrollDrag;
              this.scrollDrag = null;
              if (!drag.scrolled) {
                const clickCount2 = this.#nextClickCount(cssX, cssY, drag.button);
                const button2 = MOUSE_BUTTON_MAP[drag.button] ?? "left";
                await cdp.send("Input.dispatchMouseEvent", {
                  type: "mousePressed",
                  x: cssX,
                  y: cssY,
                  button: button2,
                  buttons: 1,
                  modifiers,
                  clickCount: clickCount2
                });
                await cdp.send("Input.dispatchMouseEvent", {
                  type: "mouseReleased",
                  x: cssX,
                  y: cssY,
                  button: button2,
                  buttons: 0,
                  modifiers,
                  clickCount: clickCount2
                });
              }
              continue;
            }
          }
          const type = event.action === "down" ? "mousePressed" : event.action === "up" ? "mouseReleased" : "mouseMoved";
          const button = MOUSE_BUTTON_MAP[event.button] ?? "none";
          let clickCount = 0;
          if (event.action === "down") {
            clickCount = this.#nextClickCount(cssX, cssY, event.button);
          } else if (event.action === "up") {
            clickCount = this.lastClick.button === event.button ? Math.max(1, this.lastClick.count) : 1;
          }
          await cdp.send("Input.dispatchMouseEvent", {
            type,
            x: cssX,
            y: cssY,
            button,
            buttons: event.buttons,
            modifiers,
            clickCount
          });
        } else if (event.type === "wheel") {
          const { x: wheelX, y: wheelY } = toCssCoords(event.x, event.y);
          await cdp.send("Input.dispatchMouseEvent", {
            type: "mouseWheel",
            x: wheelX,
            y: wheelY,
            deltaX: event.deltaX,
            deltaY: event.deltaY,
            modifiers: toModifierBitmask(event.modifiers)
          });
        } else if (event.type === "key") {
          const modifiers = toModifierBitmask(event.modifiers);
          const keyCode = resolveKeyCode(event);
          const isPrintable = event.key.length === 1 && !event.modifiers.ctrl && !event.modifiers.meta && !event.modifiers.alt;
          if (event.action === "down") {
            const commands = resolveEditCommands(event);
            const payload = {
              type: isPrintable ? "keyDown" : "rawKeyDown",
              key: event.key,
              code: event.code,
              windowsVirtualKeyCode: keyCode,
              nativeVirtualKeyCode: keyCode,
              modifiers
            };
            if (isPrintable) {
              payload.text = event.key;
              payload.unmodifiedText = event.key;
            }
            if (commands) {
              payload.commands = commands;
            }
            await cdp.send("Input.dispatchKeyEvent", payload);
          } else {
            await cdp.send("Input.dispatchKeyEvent", {
              type: "keyUp",
              key: event.key,
              code: event.code,
              windowsVirtualKeyCode: keyCode,
              nativeVirtualKeyCode: keyCode,
              modifiers
            });
          }
        } else if (event.type === "text") {
          await cdp.send("Input.insertText", { text: event.text });
        }
      } catch (err) {
        if (isTargetClosedError(err)) {
          return;
        }
        throw err;
      }
    }
  }
  async insertText(text, { submit = false } = {}) {
    this.markActivity();
    const tab = await this.browserManager.ensureActiveTab();
    const cdp = await this.#ensureCdp(tab);
    if (this.#hasActiveViewers() && !this.screencastRunning) {
      void this.#startScreencast(tab).catch(() => void 0);
    }
    if (text.length > 0) {
      await cdp.send("Input.insertText", { text });
    }
    if (submit) {
      await cdp.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        modifiers: 0
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        modifiers: 0
      });
    }
  }
  async resize(width, height) {
    const settled = await this.browserManager.applyHostSurfaceResize(width, height);
    if (settled.changed) {
      await this.handleViewportChanged();
    } else if (!this.latestFrame && this.#hasActiveViewers()) {
      await this.captureImmediateFrame().catch(() => void 0);
    }
    return {
      width: settled.width,
      height: settled.height
    };
  }
  async readClipboard() {
    try {
      const tab = await this.browserManager.ensureActiveTab();
      const text = await tab.page.evaluate(() => {
        const SENSITIVE_AUTOCOMPLETE = /* @__PURE__ */ new Set([
          "current-password",
          "new-password",
          "one-time-code",
          "cc-number",
          "cc-csc"
        ]);
        const isSensitive = (el) => {
          if (!el || el.nodeType !== 1) return false;
          if (el.tagName === "INPUT") {
            const type = (el.getAttribute("type") || "text").toLowerCase();
            if (type === "password") return true;
          }
          if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
            const ac = (el.getAttribute("autocomplete") || "").toLowerCase().trim();
            if (ac) {
              for (const token2 of ac.split(/\s+/)) {
                if (SENSITIVE_AUTOCOMPLETE.has(token2)) return true;
              }
            }
          }
          return false;
        };
        const active = document.activeElement;
        if (isSensitive(active)) {
          return "";
        }
        if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA") && typeof active.selectionStart === "number" && typeof active.selectionEnd === "number" && active.selectionEnd > active.selectionStart) {
          return String(active.value || "").slice(active.selectionStart, active.selectionEnd);
        }
        return window.getSelection()?.toString() || "";
      });
      return { text: String(text || "") };
    } catch (err) {
      if (isTargetClosedError(err)) {
        return { text: "" };
      }
      throw err;
    }
  }
  getStats() {
    return {
      screencastRunning: this.screencastRunning,
      qualityMode: this.qualityMode,
      inputMode: this.inputMode,
      activePolls: this.activePolls,
      frameSeq: this.frameSeq,
      viewportGen: this.viewportGen
    };
  }
  async close() {
    clearInterval(this.idleTimer);
    for (const waiter of [...this.waiters]) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    this.waiters.clear();
    await this.#unbindScreencastCdp();
  }
};

// src/service/main.js
var MAX_BODY_BYTES = 2 * 1024 * 1024;
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var token = process.env.OPENCHAMBER_SERVICE_TOKEN || "";
if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  console.error("OPENCHAMBER_SERVICE_PORT must be a valid TCP port.");
  process.exit(1);
}
if (!token) {
  console.error("OPENCHAMBER_SERVICE_TOKEN must be set.");
  process.exit(1);
}
var expectedAuthBuffer = Buffer.from(`Bearer ${token}`, "utf8");
function isAuthorized(req) {
  const header = req.headers.authorization;
  if (typeof header !== "string") {
    return false;
  }
  const actual = Buffer.from(header, "utf8");
  if (actual.length !== expectedAuthBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(actual, expectedAuthBuffer);
}
function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
    "Cache-Control": "no-store"
  });
  res.end(body);
}
function readBodyBuffer(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error("Request body too large");
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
async function readBody(req) {
  const buf = await readBodyBuffer(req, MAX_BODY_BYTES);
  return buf.toString("utf8");
}
function parseJsonBody(raw) {
  if (!raw.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
var browserManager = new BrowserManager();
var surfaceManager = new SurfaceManager(browserManager);
function getUiState() {
  return browserManager.getUiState({
    quality: surfaceManager.getQualityMode(),
    inputMode: surfaceManager.getInputMode()
  });
}
function parseFrameSeqHeader(req) {
  const raw = req.headers[SURFACE_FRAME_SEQ_HEADER];
  if (typeof raw !== "string" || !raw.trim()) {
    return null;
  }
  const n = Number(raw.trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}
var server = http.createServer(async (req, res) => {
  if (!isAuthorized(req)) {
    sendJson(res, 401, { error: "Unauthorized" });
    return;
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || "/", `http://127.0.0.1:${port}`);
  } catch {
    sendJson(res, 400, { error: "Invalid request URL" });
    return;
  }
  const { pathname, searchParams } = parsedUrl;
  const method = (req.method || "GET").toUpperCase();
  try {
    if (method === "GET" && pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        mode: browserManager.mode,
        connected: Boolean(browserManager.context)
      });
      return;
    }
    if (method === "POST" && pathname === BROWSER_PROVIDER_PATH) {
      const raw = await readBody(req);
      const parsed = readBrowserProviderRequest(raw);
      if (!parsed) {
        sendJson(res, 400, { error: "Invalid browser provider request" });
        return;
      }
      surfaceManager.setAgentActive(true);
      try {
        const result = await handleBrowserAction(browserManager, surfaceManager, parsed);
        sendJson(res, 200, result);
      } finally {
        surfaceManager.setAgentActive(false);
      }
      return;
    }
    if (method === "GET" && pathname === SURFACE_FRAME_PATH) {
      const afterRaw = Number(searchParams.get("after") ?? "0");
      const waitRaw = Number(searchParams.get("wait") ?? String(SURFACE_FRAME_WAIT_MS));
      const after = Number.isFinite(afterRaw) && afterRaw >= 0 ? Math.floor(afterRaw) : 0;
      const waitMs = Number.isFinite(waitRaw) && waitRaw >= 0 ? waitRaw : SURFACE_FRAME_WAIT_MS;
      const frame = await surfaceManager.getFrame({ after, waitMs, req });
      if (res.destroyed || res.writableEnded) {
        return;
      }
      if (!frame) {
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      const headers = {
        "Content-Type": frame.mime,
        "Content-Length": String(frame.bytes.length),
        "Cache-Control": "no-store",
        [SURFACE_SEQ_HEADER]: String(frame.seq),
        [SURFACE_WIDTH_HEADER]: String(frame.width),
        [SURFACE_HEIGHT_HEADER]: String(frame.height)
      };
      const safeTitle = sanitizeHeaderTitle(frame.title);
      if (safeTitle) {
        headers[SURFACE_TITLE_HEADER] = safeTitle;
      }
      if (frame.agentActive) {
        headers[SURFACE_AGENT_ACTIVE_HEADER] = "1";
      }
      res.writeHead(200, headers);
      res.end(frame.bytes);
      return;
    }
    if (method === "POST" && pathname === SURFACE_INPUT_PATH) {
      const raw = await readBody(req);
      const batch = readSurfaceInputBatch(raw);
      if (!batch) {
        sendJson(res, 400, { error: "Invalid surface input batch" });
        return;
      }
      const frameSeq = parseFrameSeqHeader(req);
      try {
        await surfaceManager.dispatchInput(batch, { frameSeq });
        sendJson(res, 200, { ok: true });
      } catch (err) {
        if (err instanceof StaleInputError || err?.statusCode === 409) {
          sendJson(res, 409, { error: err.message });
          return;
        }
        throw err;
      }
      return;
    }
    if (method === "POST" && pathname === SURFACE_CONTROL_PATH) {
      const raw = await readBody(req);
      const notice = readSurfaceControlNotice(raw);
      if (!notice) {
        sendJson(res, 400, { error: "Invalid surface control notice" });
        return;
      }
      surfaceManager.setControl(notice);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === "POST" && pathname === SURFACE_RESIZE_PATH) {
      const raw = await readBody(req);
      const resizeReq = readSurfaceResizeRequest(raw);
      if (!resizeReq) {
        sendJson(res, 400, { error: "Invalid surface resize request" });
        return;
      }
      const settled = await surfaceManager.resize(resizeReq.width, resizeReq.height);
      sendJson(res, 200, settled);
      return;
    }
    if (method === "GET" && pathname === SURFACE_CLIPBOARD_PATH) {
      const clipboard = await surfaceManager.readClipboard();
      sendJson(res, 200, clipboard);
      return;
    }
    if (method === "GET" && pathname === "/ui/state") {
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    if (method === "GET" && pathname === "/ui/stats") {
      sendJson(res, 200, {
        ...surfaceManager.getStats(),
        mode: browserManager.mode,
        connected: Boolean(browserManager.context),
        cdpTarget: browserManager.config.cdpTarget,
        viewerUrl: browserManager.config.viewerUrl,
        viewportMode: browserManager.viewportMode,
        zoomPercent: browserManager.zoomPercent,
        clientDpr: browserManager.clientDpr,
        gpuRequested: browserManager.gpuRequested,
        gpuBackend: browserManager.gpuBackend,
        gpuFallback: browserManager.gpuFallback,
        display: browserManager.activeDisplay || "headless",
        maxTabs: browserManager.config.maxTabs
      });
      return;
    }
    if (method === "POST" && pathname === "/ui/navigate") {
      const payload = parseJsonBody(await readBody(req));
      if (!payload || typeof payload.url !== "string") {
        sendJson(res, 400, { error: "Missing url" });
        return;
      }
      let targetUrl;
      try {
        targetUrl = normalizeUserUrl(payload.url);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid url" });
        return;
      }
      if (!targetUrl) {
        sendJson(res, 400, { error: "Empty url" });
        return;
      }
      const tab = await browserManager.ensureActiveTab();
      try {
        await browserManager.navigateTab(tab, targetUrl, 15e3);
        surfaceManager.notifyContentChanged();
        const state = await getUiState();
        sendJson(res, 200, state);
      } catch (err) {
        surfaceManager.notifyContentChanged();
        const state = await getUiState();
        sendJson(res, 502, {
          error: err instanceof Error ? err.message.split("\n")[0] : "Navigation failed",
          state
        });
      }
      return;
    }
    if (method === "POST" && pathname === "/ui/nav") {
      const payload = parseJsonBody(await readBody(req));
      const action = payload?.action;
      if (action !== "back" && action !== "forward" && action !== "reload" && action !== "stop") {
        sendJson(res, 400, { error: "action must be back, forward, reload, or stop" });
        return;
      }
      const tab = await browserManager.ensureActiveTab();
      try {
        if (action === "stop") {
          await browserManager.stopTabLoading(tab);
        } else if (action === "back") {
          tab.loading = true;
          tab.lastError = null;
          const response = await tab.page.goBack({ waitUntil: "commit", timeout: 12e3 });
          if (!response) {
            tab.loading = false;
          }
        } else if (action === "forward") {
          tab.loading = true;
          tab.lastError = null;
          const response = await tab.page.goForward({ waitUntil: "commit", timeout: 12e3 });
          if (!response) {
            tab.loading = false;
          }
        } else {
          tab.loading = true;
          tab.lastError = null;
          await tab.page.reload({ waitUntil: "commit", timeout: 15e3 });
        }
        surfaceManager.notifyContentChanged();
        const state = await getUiState();
        sendJson(res, 200, state);
      } catch (err) {
        tab.loading = false;
        const msg = err instanceof Error ? err.message.split("\n")[0] : `${action} failed`;
        tab.lastError = msg;
        surfaceManager.notifyContentChanged();
        const state = await getUiState();
        sendJson(res, 502, { error: msg, state });
      }
      return;
    }
    if (method === "POST" && pathname === "/ui/viewport") {
      const payload = parseJsonBody(await readBody(req));
      if (!payload) {
        sendJson(res, 400, { error: "Invalid viewport payload" });
        return;
      }
      if (typeof payload.mode === "string") {
        if (payload.mode !== "auto" && payload.mode !== "desktop" && payload.mode !== "mobile") {
          sendJson(res, 400, { error: "mode must be auto, desktop, or mobile" });
          return;
        }
        await browserManager.setViewportMode(payload.mode);
        await surfaceManager.handleViewportChanged();
      } else if (payload.hintWidth !== void 0 || payload.dpr !== void 0) {
        const applied = await browserManager.applyPanelViewportHint(
          payload.hintWidth,
          payload.hintHeight,
          payload.dpr
        );
        if (applied) {
          await surfaceManager.handleViewportChanged();
        }
      } else {
        sendJson(res, 400, { error: "Provide mode, hintWidth, or dpr" });
        return;
      }
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    if (method === "POST" && pathname === "/ui/zoom") {
      const payload = parseJsonBody(await readBody(req));
      if (!payload) {
        sendJson(res, 400, { error: "Invalid zoom payload" });
        return;
      }
      let targetZoom;
      if (typeof payload.action === "string") {
        if (payload.action !== "in" && payload.action !== "out" && payload.action !== "reset") {
          sendJson(res, 400, { error: "action must be in, out, or reset" });
          return;
        }
        targetZoom = stepZoomPercent(browserManager.zoomPercent, payload.action);
      } else if (payload.percent !== void 0 && Number.isFinite(Number(payload.percent))) {
        targetZoom = normalizeZoomPercent(payload.percent);
      } else {
        sendJson(res, 400, { error: "Provide action (in/out/reset) or numeric percent" });
        return;
      }
      await browserManager.setZoomPercent(targetZoom);
      await surfaceManager.handleViewportChanged();
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    if (method === "POST" && pathname === "/ui/quality") {
      const payload = parseJsonBody(await readBody(req));
      const quality = payload?.quality;
      if (quality !== "smooth" && quality !== "hd") {
        sendJson(res, 400, { error: "quality must be smooth or hd" });
        return;
      }
      await surfaceManager.setQualityMode(quality);
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    if (method === "POST" && pathname === "/ui/input-mode") {
      const payload = parseJsonBody(await readBody(req));
      const mode = payload?.mode;
      if (mode !== "drag" && mode !== "scroll") {
        sendJson(res, 400, { error: "mode must be drag or scroll" });
        return;
      }
      surfaceManager.setInputMode(mode);
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    if (method === "POST" && pathname === "/ui/type") {
      const payload = parseJsonBody(await readBody(req));
      if (!payload || typeof payload.text !== "string") {
        sendJson(res, 400, { error: "Missing text" });
        return;
      }
      if (payload.text.length > SURFACE_TEXT_MAX) {
        sendJson(res, 400, { error: `Text exceeds maximum length of ${SURFACE_TEXT_MAX}` });
        return;
      }
      await surfaceManager.insertText(payload.text, { submit: Boolean(payload.submit) });
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === "POST" && pathname === "/ui/dialog") {
      const payload = parseJsonBody(await readBody(req));
      if (!payload || typeof payload.id !== "string") {
        sendJson(res, 400, { error: "Missing dialog id" });
        return;
      }
      const handled = await browserManager.resolveDialog(payload.id, {
        accept: payload.accept !== false,
        promptText: typeof payload.promptText === "string" ? payload.promptText : void 0
      });
      if (!handled) {
        sendJson(res, 404, { error: "Dialog not found or already resolved" });
        return;
      }
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    if (method === "POST" && pathname === "/ui/tab/new") {
      const payload = parseJsonBody(await readBody(req));
      let tab;
      try {
        tab = await browserManager.createTab({ background: false, createdByAgent: false });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unable to create tab";
        sendJson(res, 409, { error: msg });
        return;
      }
      const requestedUrl = typeof payload?.url === "string" && payload.url.trim() ? payload.url : browserManager.config.defaultUrl;
      if (requestedUrl) {
        try {
          const targetUrl = normalizeUserUrl(requestedUrl);
          if (targetUrl) {
            await browserManager.navigateTab(tab, targetUrl, 15e3);
          }
        } catch {
        }
      }
      surfaceManager.notifyContentChanged();
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    if (method === "POST" && pathname === "/ui/tab/select") {
      const payload = parseJsonBody(await readBody(req));
      if (!payload || typeof payload.tabId !== "string") {
        sendJson(res, 400, { error: "Missing tabId" });
        return;
      }
      await browserManager.ensureContext();
      if (!browserManager.setActiveTab(payload.tabId)) {
        sendJson(res, 404, { error: `Unknown tabId "${payload.tabId}"` });
        return;
      }
      await browserManager.syncActiveTabViewport().catch(() => void 0);
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    if (method === "POST" && pathname === "/ui/tab/close") {
      const payload = parseJsonBody(await readBody(req));
      await browserManager.ensureContext();
      const tabId = typeof payload?.tabId === "string" ? payload.tabId : browserManager.activeTabId;
      if (!tabId || !await browserManager.closeTab(tabId)) {
        sendJson(res, 404, { error: "Tab not found" });
        return;
      }
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    if (method === "POST" && pathname === "/ui/tab/close-others") {
      const payload = parseJsonBody(await readBody(req));
      await browserManager.ensureContext();
      const keepTabId = typeof payload?.keepTabId === "string" ? payload.keepTabId : browserManager.activeTabId;
      await browserManager.closeOtherTabs(keepTabId);
      surfaceManager.notifyContentChanged();
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    if (method === "GET" && pathname.startsWith("/ui/downloads/")) {
      const downloadId = decodeURIComponent(pathname.slice("/ui/downloads/".length));
      const entry = browserManager.getDownloadById(downloadId);
      if (!entry || entry.state !== "completed" || !entry.path) {
        sendJson(res, 404, { error: "Download not found or not yet completed" });
        return;
      }
      const stat = await fs3.stat(entry.path).catch(() => null);
      if (!stat || !stat.isFile()) {
        sendJson(res, 404, { error: "Downloaded file is no longer available on disk" });
        return;
      }
      if (stat.size > GUEST_SERVICE_BYTES_MAX) {
        sendJson(res, 413, {
          error: `File exceeds transfer limit (${Math.round(GUEST_SERVICE_BYTES_MAX / (1024 * 1024))} MiB). Access it directly at: ${entry.path}`
        });
        return;
      }
      const bytes = await fs3.readFile(entry.path);
      const safeHeaderName = entry.filename.replace(/["\\\r\n]/g, "_");
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(bytes.length),
        "Content-Disposition": `attachment; filename="${safeHeaderName}"`,
        "Cache-Control": "no-store"
      });
      res.end(bytes);
      return;
    }
    if (method === "POST" && pathname === "/ui/downloads/clear") {
      await browserManager.clearDownloads();
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    if (method === "POST" && pathname === "/ui/upload") {
      const contentType = String(req.headers["content-type"] || "").toLowerCase();
      if (contentType.includes("application/json")) {
        const payload = parseJsonBody(await readBody(req));
        const chooserId2 = payload?.id || payload?.chooserId;
        const files = Array.isArray(payload?.files) ? payload.files : [];
        if (typeof chooserId2 !== "string" || !chooserId2 || files.length === 0) {
          sendJson(res, 400, { error: "Missing chooserId or files" });
          return;
        }
        try {
          for (const file of files) {
            if (!file || typeof file.name !== "string" || typeof file.contentBase64 !== "string") {
              sendJson(res, 400, { error: "Each file requires name and contentBase64" });
              return;
            }
            const buf = Buffer.from(file.contentBase64, "base64");
            await browserManager.stageUploadFile(chooserId2, file.name, buf);
          }
          await browserManager.commitFileChooser(chooserId2);
          surfaceManager.notifyContentChanged();
          const state = await getUiState();
          sendJson(res, 200, state);
        } catch (err) {
          sendJson(res, 404, { error: err instanceof Error ? err.message : "Upload failed" });
        }
        return;
      }
      const chooserId = searchParams.get("chooserId") || "";
      const filename = searchParams.get("name") || "upload.bin";
      const finish = searchParams.get("finish") !== "0";
      if (!chooserId) {
        sendJson(res, 400, { error: "Missing chooserId query parameter" });
        return;
      }
      const bytes = await readBodyBuffer(req, GUEST_SERVICE_BYTES_MAX);
      try {
        await browserManager.stageUploadFile(chooserId, filename, bytes);
        if (finish) {
          await browserManager.commitFileChooser(chooserId);
          surfaceManager.notifyContentChanged();
        }
        const state = await getUiState();
        sendJson(res, 200, state);
      } catch (err) {
        sendJson(res, 404, { error: err instanceof Error ? err.message : "Upload failed" });
      }
      return;
    }
    if (method === "POST" && pathname === "/ui/upload/cancel") {
      const payload = parseJsonBody(await readBody(req));
      if (!payload || typeof payload.id !== "string") {
        sendJson(res, 400, { error: "Missing file chooser id" });
        return;
      }
      await browserManager.cancelFileChooser(payload.id);
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }
    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    if (!res.headersSent) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      sendJson(res, status, {
        error: err instanceof Error ? err.message : "Internal service error"
      });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});
var shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  const forceExit = setTimeout(() => {
    process.exit(0);
  }, 4500);
  forceExit.unref?.();
  try {
    await new Promise((resolve) => server.close(() => resolve()));
  } catch {
  }
  await surfaceManager.close().catch(() => void 0);
  await browserManager.close().catch(() => void 0);
  process.exit(0);
}
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
server.listen(port, "127.0.0.1", () => {
});
