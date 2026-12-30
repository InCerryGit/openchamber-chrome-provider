import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import {
  DEFAULT_XVFB_PATH,
  FALLBACK_PROFILE_DIR,
  detectGpuBackend,
  pathExists,
  readChromeConfig,
  resolveChromeBinary,
  sanitizeDownloadFilename,
} from './config.js';

export const VIEWPORT_PRESETS = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1280, height: 800 },
};

export const ZOOM_LEVELS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];

const MAX_CONSOLE_PROBLEMS = 50;
const MAX_SURFACE_DIM = 1920;
const MIN_SURFACE_DIM = 240;
const MIN_ZOOM_WIDTH = 320;
const MAX_ZOOM_WIDTH = 2560;
const MIN_ZOOM_HEIGHT = 320;
const MAX_ZOOM_HEIGHT = 2000;
const MIN_CLIENT_DPR = 1;
const MAX_CLIENT_DPR = 3;
const DIALOG_AUTO_DISMISS_MS = 60_000;
const FILE_CHOOSER_AUTO_CANCEL_MS = 120_000;
const MAX_DOWNLOAD_HISTORY = 30;
const DOWNLOAD_RETENTION_MS = 24 * 60 * 60 * 1000;

export function normalizeZoomPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return 100;
  }
  const minZoom = ZOOM_LEVELS[0];
  const maxZoom = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
  return Math.max(minZoom, Math.min(maxZoom, Math.round(n)));
}

export function stepZoomPercent(current, direction) {
  const cur = normalizeZoomPercent(current);
  if (direction === 'reset') {
    return 100;
  }
  if (direction === 'in') {
    const next = ZOOM_LEVELS.find((level) => level > cur);
    return next ?? ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
  }
  if (direction === 'out') {
    for (let i = ZOOM_LEVELS.length - 1; i >= 0; i -= 1) {
      if (ZOOM_LEVELS[i] < cur) {
        return ZOOM_LEVELS[i];
      }
    }
    return ZOOM_LEVELS[0];
  }
  return cur;
}

export function applyZoomToViewport(baseSize, zoomPercent = 100) {
  const baseWidth = Math.max(MIN_SURFACE_DIM, Math.round(Number(baseSize?.width) || 1280));
  const baseHeight = Math.max(MIN_SURFACE_DIM, Math.round(Number(baseSize?.height) || 800));
  const zoom = normalizeZoomPercent(zoomPercent);
  if (zoom === 100) {
    return { width: baseWidth, height: baseHeight };
  }
  // Inverse viewport scaling: zooming out expands the logical CSS viewport (more content fits on screen);
  // zooming in shrinks it (larger text & controls). Zero DOM/JS injection keeps anti-bot hygiene intact.
  const factor = zoom / 100;
  return {
    width: Math.max(MIN_ZOOM_WIDTH, Math.min(MAX_ZOOM_WIDTH, Math.round(baseWidth / factor))),
    height: Math.max(MIN_ZOOM_HEIGHT, Math.min(MAX_ZOOM_HEIGHT, Math.round(baseHeight / factor))),
  };
}

export function clampClientDpr(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return 1;
  }
  return Math.max(MIN_CLIENT_DPR, Math.min(MAX_CLIENT_DPR, n));
}

export function normalizeSurfaceDimensions(rawWidth, rawHeight) {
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

export function computeLogicalSurfaceSize(rawWidth, rawHeight, dpr = 1) {
  const safeDpr = clampClientDpr(dpr);
  return normalizeSurfaceDimensions(rawWidth / safeDpr, rawHeight / safeDpr);
}

export function isTargetClosedError(err) {
  const msg = String(err?.message || err || '');
  return (
    msg.includes('Target closed') ||
    msg.includes('Target page, context or browser has been closed') ||
    msg.includes('Session closed') ||
    msg.includes('Browser has been closed') ||
    msg.includes('Execution context was destroyed')
  );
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

export class BrowserManager {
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
    this.gpuBackend = 'software';
    this.gpuFallback = false;

    this.tabs = new Map();
    this.pageToId = new WeakMap();
    this.cdpSessions = new Map();
    this.pendingDialogs = new Map();
    this.nextDialogSeq = 1;
    this.pendingFileChoosers = new Map();
    this.nextFileChooserSeq = 1;
    this.stagedUploadFiles = new Set();
    this.downloads = new Map();
    this.nextDownloadSeq = 1;
    this.nextTabSeq = 1;
    this.activeTabId = null;

    this.pendingBackgroundCount = 0;

    // Viewport state:
    // - viewportMode: 'auto' | 'desktop' | 'mobile'
    // - clientDpr: devicePixelRatio reported by the panel iframe (1..3)
    // - rawHostSurfaceSize: latest device-pixel dimensions from OpenChamber /surface/resize
    // - hostSurfaceSize: logical CSS dimensions derived from rawHostSurfaceSize / clientDpr
    // - panelHintSize: initial CSS width-based hint from panel iframe before host resize arrives
    this.viewportMode = 'auto';
    this.zoomPercent = 100;
    this.clientDpr = 1;
    this.hasHostSurfaceResize = false;
    this.rawHostSurfaceSize = null;
    this.hostSurfaceSize = null;
    this.panelHintSize = null;
    this.surfaceSize = { width: 1280, height: 800 };

    this.activeTabListeners = new Set();
    this.pageUpdateListeners = new Set();
    this.contextResetListeners = new Set();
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

  notifyPageUpdated(tabId, reason = 'update') {
    if (tabId !== this.activeTabId) {
      return;
    }
    for (const listener of this.pageUpdateListeners) {
      try {
        listener(tabId, reason);
      } catch {
        // Ignore listener errors.
      }
    }
  }

  notifyActiveTabChanged() {
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) ?? null : null;
    for (const listener of this.activeTabListeners) {
      try {
        listener(active);
      } catch {
        // Ignore listener errors so tab switching never fails.
      }
    }
  }

  notifyContextReset() {
    for (const listener of this.contextResetListeners) {
      try {
        listener();
      } catch {
        // Ignore listener errors.
      }
    }
  }

  resolveDataDir() {
    const dataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR?.trim();
    if (dataDir) {
      return dataDir;
    }
    return path.dirname(FALLBACK_PROFILE_DIR);
  }

  resolveProfileDir() {
    const dataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR?.trim();
    if (dataDir) {
      return path.join(dataDir, 'chrome-profile');
    }
    return FALLBACK_PROFILE_DIR;
  }

  resolveDownloadsDir() {
    return path.join(this.resolveDataDir(), 'downloads');
  }

  resolveUploadsDir() {
    return path.join(this.resolveDataDir(), 'uploads');
  }

  async resolveChromePath() {
    return resolveChromeBinary({ binOverride: this.config.binOverride });
  }

  shouldPreserveExternalViewport() {
    return this.mode === 'cdp' && this.viewportMode === 'auto' && this.zoomPercent === 100;
  }

  getTabViewportSize(tab) {
    if (this.mode === 'cdp') {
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
    if (this.mode === 'cdp') {
      const cdp = await this.getOrCreateCdpSession(tab);
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: target.width,
        height: target.height,
        deviceScaleFactor: 0,
        mobile: this.viewportMode === 'mobile',
      });
    } else {
      await tab.page.setViewportSize(target);
    }
    tab.viewportOverridden = true;
    tab.viewport = {
      mode: modeLabel ?? (this.viewportMode === 'auto' ? this.#inferViewportMode(target.width, target.height) : this.viewportMode),
      width: target.width,
      height: target.height,
    };
  }

  async #restoreExternalNativeViewport(tab) {
    try {
      const cdp = await this.getOrCreateCdpSession(tab);
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      const metrics = await cdp.send('Page.getLayoutMetrics').catch(() => null);
      const cssViewport = metrics?.cssVisualViewport ?? metrics?.visualViewport ?? metrics?.cssLayoutViewport ?? metrics?.layoutViewport;
      const width = Math.round(Number(cssViewport?.clientWidth) || 0);
      const height = Math.round(Number(cssViewport?.clientHeight) || 0);
      if (width > 0 && height > 0) {
        tab.nativeViewport = { width, height };
      }
    } catch {
      // Ignore if CDP session cannot clear override or query layout metrics.
    }
    tab.viewportOverridden = false;
    tab.viewport = null;
    return this.getTabViewportSize(tab);
  }

  #resolveBaseViewportSize() {
    if (this.viewportMode === 'desktop') {
      return { ...VIEWPORT_PRESETS.desktop };
    }
    if (this.viewportMode === 'mobile') {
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
    if (this.config.disableXvfb || process.platform !== 'linux') {
      return null;
    }
    if (!(await pathExists(DEFAULT_XVFB_PATH))) {
      return null;
    }

    const displayNum = await findFreeDisplayNumber();
    const display = `:${displayNum}`;
    const proc = spawn(
      DEFAULT_XVFB_PATH,
      [display, '-screen', '0', '1920x1080x24', '-ac', '+render', '-noreset'],
      { stdio: ['ignore', 'ignore', 'ignore'] },
    );

    proc.once('exit', () => {
      if (this.xvfbProc === proc) {
        this.xvfbProc = null;
        this.xvfbDisplay = null;
      }
    });

    const lockPath = `/tmp/.X${displayNum}-lock`;
    const sockPath = `/tmp/.X11-unix/X${displayNum}`;
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        return null;
      }
      // On WSL2, /tmp/.X11-unix is read-only (WSLg) so Xvfb binds an abstract socket and writes .X<n>-lock.
      if ((await pathExists(sockPath)) || (await pathExists(lockPath))) {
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

    proc.kill('SIGTERM');
    return null;
  }

  #stopXvfb() {
    const proc = this.xvfbProc;
    this.xvfbProc = null;
    this.xvfbDisplay = null;
    if (proc && proc.exitCode === null) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // Ignore kill errors.
      }
    }
  }

  async #resolveLaunchDisplay() {
    if (this.config.headlessMode === 'true') {
      return null;
    }
    if (process.platform === 'linux') {
      const xvfbDisplay = await this.#ensureXvfb();
      if (xvfbDisplay) {
        return xvfbDisplay;
      }
      const existingDisplay = process.env.DISPLAY?.trim();
      if (existingDisplay) {
        return existingDisplay;
      }
      if (this.config.headlessMode === 'false') {
        throw new Error(
          'OPENCHAMBER_CHROME_HEADLESS=false requires Xvfb or an active DISPLAY on Linux, ' +
          'but neither was found. Install xvfb or set OPENCHAMBER_CHROME_HEADLESS=auto.',
        );
      }
      return null;
    }
    // On macOS / Windows, default to headless in 'auto' mode to avoid stealing focus with desktop windows.
    return this.config.headlessMode === 'false' ? 'native' : null;
  }

  #resetContextState(closedContext) {
    if (this.context !== closedContext) {
      return;
    }
    this.#clearAllDialogs();
    this.#clearAllFileChoosers();
    if (this.cdpContextPageHandler && closedContext?.off) {
      closedContext.off('page', this.cdpContextPageHandler);
    }
    if (this.cdpContextCloseHandler && closedContext?.off) {
      closedContext.off('close', this.cdpContextCloseHandler);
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
      const url = page.url() || '';
      return url.startsWith('chrome-extension://') || url.startsWith('devtools://');
    } catch {
      return false;
    }
  }

  async #connectOverCdp() {
    const browser = await chromium.connectOverCDP(this.config.cdpUrl);
    this.cdpBrowser = browser;
    this.activeDisplay = 'cdp';
    this.gpuRequested = false;
    this.gpuBackend = 'external-cdp';
    this.gpuFallback = false;

    const existingContexts = browser.contexts();
    const context = existingContexts.length > 0
      ? existingContexts[0]
      : await browser.newContext({ acceptDownloads: true });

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
        ownerSessionId: null,
      });
      if (!isBackground || !this.activeTabId) {
        this.setActiveTab(record.id);
      }
    };

    this.cdpContextCloseHandler = onClose;
    this.cdpContextPageHandler = onPage;
    context.on('close', onClose);
    context.on('page', onPage);
    browser.on('disconnected', onClose);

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
      throw new Error('Browser service is shutting down.');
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
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-infobars',
      '--lang=zh-CN',
      '--accept-lang=zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
    ];

    if (!isHeaded) {
      args.unshift('--headless=new');
    }

    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      args.push('--no-sandbox', '--disable-setuid-sandbox');
    }

    const env = { ...process.env, TZ: this.config.timezone };
    if (isHeaded && display !== 'native') {
      env.DISPLAY = display;
    }

    const ignoreDefaultArgs = ['--enable-automation'];
    if (gpuBackend === 'wsl-d3d12' || gpuBackend === 'linux-egl') {
      if (gpuBackend === 'wsl-d3d12') {
        // WSL2 Mesa D3D12 over EGL exposes host GPU without desktop windows.
        env.GALLIUM_DRIVER = 'd3d12';
        env.LIBGL_ALWAYS_SOFTWARE = '0';
      }
      args.push(
        '--enable-gpu',
        '--ignore-gpu-blocklist',
        '--use-gl=angle',
        '--use-angle=gl-egl',
        '--enable-gpu-rasterization',
        '--enable-zero-copy',
      );
      ignoreDefaultArgs.push(
        '--use-gl=angle',
        '--use-angle=swiftshader-webgl',
        '--enable-unsafe-swiftshader',
      );
    }

    if (this.config.extraArgs.length > 0) {
      args.push(...this.config.extraArgs);
    }

    const launchOptions = {
      executablePath,
      headless: false, // Controlled explicitly via private Xvfb/DISPLAY or --headless=new above
      acceptDownloads: true,
      env,
      args,
      ignoreDefaultArgs,
      viewport: { ...initialSize },
      locale: 'zh-CN',
      timezoneId: this.config.timezone,
    };

    if (this.config.proxy) {
      launchOptions.proxy = { server: this.config.proxy };
    }

    return chromium.launchPersistentContext(userDataDir, launchOptions);
  }

  async #launch() {
    if (this.mode === 'cdp') {
      return this.#connectOverCdp();
    }
    const userDataDir = this.resolveProfileDir();
    const executablePath = await this.resolveChromePath();
    await fs.mkdir(userDataDir, { recursive: true });

    const initialSize = this.resolveTargetViewportSize();
    this.surfaceSize = { ...initialSize };

    const display = await this.#resolveLaunchDisplay();
    this.activeDisplay = display;
    const gpuPlan = await detectGpuBackend({ gpuMode: this.config.gpuMode });
    const wantGpu = Boolean(display) && gpuPlan.requested;

    this.gpuRequested = wantGpu;
    this.gpuBackend = wantGpu ? gpuPlan.backend : 'software';
    this.gpuFallback = false;

    let context;
    if (wantGpu) {
      try {
        context = await this.#launchPersistent({
          userDataDir,
          executablePath,
          initialSize,
          display,
          gpuBackend: gpuPlan.backend,
        });
      } catch {
        // Automatic fallback to software rendering if GPU driver initialization fails.
        this.gpuBackend = 'software';
        this.gpuFallback = true;
        context = await this.#launchPersistent({
          userDataDir,
          executablePath,
          initialSize,
          display,
          gpuBackend: 'software',
        });
      }
    } else {
      context = await this.#launchPersistent({
        userDataDir,
        executablePath,
        initialSize,
        display,
        gpuBackend: 'software',
      });
    }

    // Do NOT inject Object.defineProperty(navigator, ...) via addInitScript:
    // with ignoreDefaultArgs(['--enable-automation']) and --disable-blink-features=AutomationControlled,
    // native Chrome already exposes navigator.webdriver === false on Navigator.prototype with
    // Object.getOwnPropertyNames(navigator) === []. Mutating navigator directly triggers anti-bot checks (e.g. JD 403).

    this.context = context;

    context.on('close', () => {
      this.#resetContextState(context);
    });

    const browser = context.browser();
    browser?.on('disconnected', () => {
      this.#resetContextState(context);
    });

    context.on('page', (page) => {
      if (this.pageToId.has(page)) {
        return;
      }
      const isBackground = this.pendingBackgroundCount > 0;
      const record = this.#registerPage(page, {
        createdByAgent: isBackground,
        ownerSessionId: null,
      });
      const targetSize = this.resolveTargetViewportSize();
      void page.setViewportSize(targetSize).then(() => {
        record.viewport = {
          mode: this.#inferViewportMode(targetSize.width, targetSize.height),
          width: targetSize.width,
          height: targetSize.height,
        };
      }).catch(() => undefined);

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
      throw new Error('Target tab is already closed.');
    }
    const existing = this.cdpSessions.get(record.id);
    if (existing) {
      return existing;
    }
    const cdp = await record.page.context().newCDPSession(record.page);
    this.cdpSessions.set(record.id, cdp);
    cdp.on('close', () => {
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
    await cdp.send('Page.stopScreencast').catch(() => undefined);
    await cdp.detach().catch(() => undefined);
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
      if (typeof title === 'string') {
        record.cachedTitle = title;
      }
    } catch {
      // Ignore transient navigation/destruction errors.
    }
  }

  #clearDialogsForTab(tabId) {
    for (const [dialogId, entry] of [...this.pendingDialogs.entries()]) {
      if (entry.tabId !== tabId) {
        continue;
      }
      clearTimeout(entry.timer);
      this.pendingDialogs.delete(dialogId);
      void entry.dialog.dismiss().catch(() => undefined);
    }
  }

  #clearAllDialogs() {
    for (const [dialogId, entry] of [...this.pendingDialogs.entries()]) {
      clearTimeout(entry.timer);
      this.pendingDialogs.delete(dialogId);
      void entry.dialog.dismiss().catch(() => undefined);
    }
  }

  #clearFileChoosersForTab(tabId) {
    for (const [chooserId, entry] of [...this.pendingFileChoosers.entries()]) {
      if (entry.tabId !== tabId) {
        continue;
      }
      clearTimeout(entry.timer);
      this.pendingFileChoosers.delete(chooserId);
      void entry.fileChooser.setFiles([]).catch(() => undefined);
    }
  }

  #clearAllFileChoosers() {
    for (const [chooserId, entry] of [...this.pendingFileChoosers.entries()]) {
      clearTimeout(entry.timer);
      this.pendingFileChoosers.delete(chooserId);
      void entry.fileChooser.setFiles([]).catch(() => undefined);
    }
  }

  getPendingFileChooser(preferredTabId = this.activeTabId) {
    let fallback = null;
    for (const entry of this.pendingFileChoosers.values()) {
      const serialized = {
        id: entry.id,
        tabId: entry.tabId,
        multiple: entry.multiple,
        timestamp: entry.timestamp,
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
      throw new Error('File chooser not found or already closed.');
    }
    const safeChooserDir = sanitizeDownloadFilename(chooserId);
    const chooserDir = path.resolve(this.resolveUploadsDir(), safeChooserDir);
    const uploadsRoot = path.resolve(this.resolveUploadsDir());
    if (!chooserDir.startsWith(uploadsRoot + path.sep)) {
      throw new Error('Invalid chooser identifier.');
    }
    await fs.mkdir(chooserDir, { recursive: true });
    const safeName = sanitizeDownloadFilename(rawFilename);
    const dest = path.resolve(chooserDir, safeName);
    if (!dest.startsWith(chooserDir + path.sep)) {
      throw new Error('Invalid upload filename.');
    }
    await fs.writeFile(dest, bytes);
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
      // File chooser may have been cancelled by navigation or tab close.
    }
    this.notifyPageUpdated(entry.tabId, 'filechooser');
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
      // Ignore already closed chooser.
    }
    for (const filePath of staged) {
      this.stagedUploadFiles.delete(filePath);
      await fs.unlink(filePath).catch(() => undefined);
    }
    this.notifyPageUpdated(entry.tabId, 'filechooser-cancel');
    return true;
  }

  async #cleanupStagedUploads() {
    const files = [...this.stagedUploadFiles];
    this.stagedUploadFiles.clear();
    await Promise.all(files.map((filePath) => fs.unlink(filePath).catch(() => undefined)));
  }

  async #resolveUniqueDownloadPath(downloadsDir, safeFilename) {
    const resolvedDir = path.resolve(downloadsDir);
    const ext = path.extname(safeFilename);
    const stem = ext ? safeFilename.slice(0, -ext.length) : safeFilename;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const candidate = attempt === 0 ? safeFilename : `${stem} (${attempt})${ext}`;
      const fullPath = path.resolve(resolvedDir, candidate);
      if (!fullPath.startsWith(resolvedDir + path.sep)) {
        throw new Error('Unsafe download path.');
      }
      if (!(await pathExists(fullPath))) {
        return { filename: candidate, fullPath };
      }
    }
    const fallbackName = `${stem}-${Date.now()}${ext}`;
    const fullPath = path.resolve(resolvedDir, fallbackName);
    return { filename: fallbackName, fullPath };
  }

  #pruneDownloads() {
    const now = Date.now();
    const entries = [...this.downloads.entries()];
    while (entries.length > MAX_DOWNLOAD_HISTORY) {
      const [oldId, oldEntry] = entries.shift();
      this.downloads.delete(oldId);
      if (oldEntry.path) {
        void fs.unlink(oldEntry.path).catch(() => undefined);
      }
    }
    for (const [id, entry] of [...this.downloads.entries()]) {
      if (entry.state !== 'in_progress' && now - entry.timestamp > DOWNLOAD_RETENTION_MS) {
        this.downloads.delete(id);
        if (entry.path) {
          void fs.unlink(entry.path).catch(() => undefined);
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
      path: '',
      state: 'in_progress',
      size: 0,
      error: null,
      timestamp: Date.now(),
    };
    this.downloads.set(id, entry);
    this.#pruneDownloads();

    try {
      const downloadsDir = this.resolveDownloadsDir();
      await fs.mkdir(downloadsDir, { recursive: true });
      const { filename, fullPath } = await this.#resolveUniqueDownloadPath(downloadsDir, safeName);
      entry.filename = filename;
      entry.path = fullPath;
      await download.saveAs(fullPath);
      const stat = await fs.stat(fullPath).catch(() => null);
      entry.size = stat?.size ?? 0;
      entry.state = 'completed';
    } catch (err) {
      entry.state = 'failed';
      entry.error = err instanceof Error ? err.message.split('\n')[0] : 'Download failed';
    }
    this.notifyPageUpdated(tabId, 'download');
  }

  listDownloads() {
    this.#pruneDownloads();
    return [...this.downloads.values()]
      .sort((a, b) => b.timestamp - a.timestamp)
      .map((entry) => ({
        id: entry.id,
        tabId: entry.tabId,
        filename: entry.filename,
        path: entry.path,
        state: entry.state,
        size: entry.size,
        error: entry.error,
        timestamp: entry.timestamp,
      }));
  }

  getDownloadById(id) {
    return this.downloads.get(id) ?? null;
  }

  async clearDownloads() {
    for (const [id, entry] of [...this.downloads.entries()]) {
      if (entry.state === 'in_progress') {
        continue;
      }
      this.downloads.delete(id);
      if (entry.path) {
        await fs.unlink(entry.path).catch(() => undefined);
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
        defaultValue: entry.defaultValue,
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
        if (entry.type === 'prompt') {
          await entry.dialog.accept(typeof promptText === 'string' ? promptText : entry.defaultValue);
        } else {
          await entry.dialog.accept();
        }
      } else {
        await entry.dialog.dismiss();
      }
    } catch {
      // Dialog may have already been dismissed by navigation or tab close.
    }
    this.notifyPageUpdated(entry.tabId, 'dialog');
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
        height: size.height,
      },
      consoleProblems: [],
      createdByAgent: Boolean(createdByAgent),
      agentUnseen: false,
      ownerSessionId: ownerSessionId ?? null,
      openedAt: Date.now(),
      loading: false,
      navSeq: 0,
      lastError: null,
      cachedTitle: '',
      cachedUrl: page.url() || 'about:blank',
      pendingAgentDialog: null,
    };

    this.tabs.set(id, record);
    this.pageToId.set(page, id);

    page.on('console', (msg) => {
      const type = msg.type();
      if (type !== 'warning' && type !== 'error') {
        return;
      }
      const loc = msg.location();
      const source = loc?.url ? `${loc.url}${loc.lineNumber ? `:${loc.lineNumber}` : ''}` : 'console';
      record.consoleProblems.push({
        level: type,
        message: msg.text().slice(0, 500),
        source: source.slice(0, 200),
      });
      if (record.consoleProblems.length > MAX_CONSOLE_PROBLEMS) {
        record.consoleProblems.shift();
      }
    });

    page.on('pageerror', (err) => {
      record.consoleProblems.push({
        level: 'error',
        message: String(err?.message || err).slice(0, 500),
        source: 'pageerror',
      });
      if (record.consoleProblems.length > MAX_CONSOLE_PROBLEMS) {
        record.consoleProblems.shift();
      }
    });

    page.on('dialog', (dialog) => {
      const agentPolicy = record.pendingAgentDialog;
      if (agentPolicy) {
        record.pendingAgentDialog = null;
        if (agentPolicy.accept) {
          void dialog.accept(agentPolicy.promptText).catch(() => undefined);
        } else {
          void dialog.dismiss().catch(() => undefined);
        }
        return;
      }

      const dialogId = `dlg-${this.nextDialogSeq++}`;
      const timer = setTimeout(() => {
        if (this.pendingDialogs.has(dialogId)) {
          this.pendingDialogs.delete(dialogId);
          void dialog.dismiss().catch(() => undefined);
          this.notifyPageUpdated(id, 'dialog-timeout');
        }
      }, DIALOG_AUTO_DISMISS_MS);
      timer.unref?.();

      this.pendingDialogs.set(dialogId, {
        id: dialogId,
        tabId: id,
        type: dialog.type(),
        message: String(dialog.message() || '').slice(0, 500),
        defaultValue: String(dialog.defaultValue() || '').slice(0, 500),
        dialog,
        createdAt: Date.now(),
        timer,
      });
      this.notifyPageUpdated(id, 'dialog');
    });

    page.on('download', (download) => {
      void this.#handleDownload(id, download);
    });

    page.on('filechooser', (fileChooser) => {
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
        timer,
      });
      this.notifyPageUpdated(id, 'filechooser');
    });

    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        record.lastError = null;
        record.cachedUrl = page.url() || record.cachedUrl;
        void this.#refreshTabMetadata(record);
        this.notifyPageUpdated(id, 'framenavigated');
      }
    });

    page.on('domcontentloaded', () => {
      void this.#refreshTabMetadata(record);
      this.notifyPageUpdated(id, 'domcontentloaded');
    });

    page.on('load', () => {
      record.loading = false;
      void this.#refreshTabMetadata(record);
      this.notifyPageUpdated(id, 'load');
    });

    page.on('close', () => {
      this.#clearDialogsForTab(id);
      this.#clearFileChoosersForTab(id);
      const cdp = this.cdpSessions.get(id);
      if (cdp) {
        this.cdpSessions.delete(id);
        void cdp.detach().catch(() => undefined);
      }
      const nextActiveId = this.activeTabId === id ? this.#pickAdjacentTabId(id) : null;
      this.tabs.delete(id);
      if (this.activeTabId === id) {
        this.activeTabId = nextActiveId && this.tabs.has(nextActiveId) ? nextActiveId : null;
        const nextTab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
        if (nextTab && !nextTab.page.isClosed()) {
          nextTab.agentUnseen = false;
          void this.syncTabViewport(nextTab).catch(() => undefined);
          void nextTab.page.bringToFront().catch(() => undefined);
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
    return 'custom';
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
      void this.syncTabViewport(record).catch(() => undefined);
      void record.page.bringToFront().catch(() => undefined);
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
    // In external CDP mode with auto viewport and 100% zoom, keep the external Chrome window's native viewport
    // instead of shrinking the user's full browser window to the sidebar preview dimensions.
    if (this.shouldPreserveExternalViewport()) {
      return false;
    }
    const target = this.resolveTargetViewportSize();
    const current = this.getTabViewportSize(record);
    if (current && current.width === target.width && current.height === target.height && (this.mode !== 'cdp' || record.viewportOverridden)) {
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
        `Tab limit reached (${this.config.maxTabs}). Close unused tabs or increase OPENCHAMBER_CHROME_MAX_TABS.`,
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
      await page.setViewportSize(targetSize).catch(() => undefined);
      record.viewportOverridden = true;
      record.viewport = {
        mode: this.#inferViewportMode(targetSize.width, targetSize.height),
        width: targetSize.width,
        height: targetSize.height,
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
    if (tabId !== undefined) {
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
      // Page may already be closing.
    }
    if (wasActive) {
      const nextTab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
      if (nextTab && !nextTab.page.isClosed()) {
        nextTab.agentUnseen = false;
        await this.syncTabViewport(nextTab).catch(() => undefined);
        void nextTab.page.bringToFront().catch(() => undefined);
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
    if (this.viewportMode === 'auto' && !this.shouldPreserveExternalViewport()) {
      const target = applyZoomToViewport(dims, this.zoomPercent);
      const effective = this.getTabViewportSize(tab);
      if (effective && effective.width === target.width && effective.height === target.height && (this.mode !== 'cdp' || tab.viewportOverridden)) {
        return { width: target.width, height: target.height, changed: false };
      }
      await this.#applyTabViewportSize(tab, target, this.#inferViewportMode(target.width, target.height));
      return { width: target.width, height: target.height, changed: true };
    }

    const activeDims = tab.page.viewportSize() ?? this.resolveTargetViewportSize();
    return {
      width: activeDims.width,
      height: activeDims.height,
      changed: false,
    };
  }

  async applyPanelViewportHint(hintWidth, hintHeight, dpr) {
    let changed = false;

    if (dpr !== undefined) {
      const nextDpr = clampClientDpr(dpr);
      if (Math.abs(nextDpr - this.clientDpr) >= 0.05) {
        this.clientDpr = nextDpr;
        if (this.rawHostSurfaceSize) {
          const recomputed = this.#computeLogicalSurfaceSize(
            this.rawHostSurfaceSize.width,
            this.rawHostSurfaceSize.height,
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

    if (!this.hasHostSurfaceResize && this.viewportMode === 'auto') {
      const w = Number(hintWidth);
      if (Number.isFinite(w) && w >= 240) {
        const rawHeight = Number.isFinite(Number(hintHeight)) && Number(hintHeight) >= 240
          ? Number(hintHeight)
          : w < 580
            ? Math.round(w * 1.45)
            : Math.round(w * 0.65);

        const dims = normalizeSurfaceDimensions(w, rawHeight);
        if (
          !this.panelHintSize ||
          Math.abs(this.panelHintSize.width - dims.width) >= 16 ||
          Math.abs(this.panelHintSize.height - dims.height) >= 16
        ) {
          this.panelHintSize = dims;
          this.surfaceSize = dims;
          changed = true;
        }
      }
    }

    if (!changed || this.viewportMode !== 'auto' || this.shouldPreserveExternalViewport()) {
      return false;
    }
    if (!this.context) {
      return true;
    }
    const tab = await this.ensureActiveTab();
    const target = this.resolveTargetViewportSize();
    await this.#applyTabViewportSize(tab, target, this.#inferViewportMode(target.width, target.height)).catch(() => undefined);
    return true;
  }

  async setViewportMode(mode) {
    if (mode !== 'auto' && mode !== 'desktop' && mode !== 'mobile') {
      throw new Error(`Unsupported viewport mode "${mode}".`);
    }
    this.viewportMode = mode;
    const tab = await this.ensureActiveTab();
    if (this.shouldPreserveExternalViewport()) {
      return this.#restoreExternalNativeViewport(tab);
    }
    const target = this.resolveTargetViewportSize();
    await this.#applyTabViewportSize(tab, target, mode === 'auto' ? this.#inferViewportMode(target.width, target.height) : mode);
    return target;
  }

  async setZoomPercent(nextPercent) {
    const targetZoom = normalizeZoomPercent(nextPercent);
    const prevZoom = this.zoomPercent;
    this.zoomPercent = targetZoom;

    const tab = await this.ensureActiveTab();
    if (this.shouldPreserveExternalViewport()) {
      const restored = prevZoom !== 100 || tab.viewportOverridden
        ? await this.#restoreExternalNativeViewport(tab)
        : this.getTabViewportSize(tab);
      return { zoomPercent: this.zoomPercent, changed: prevZoom !== targetZoom, viewport: restored };
    }

    const target = this.resolveTargetViewportSize();
    const current = this.getTabViewportSize(tab);
    const viewportChanged = !current || current.width !== target.width || current.height !== target.height || (this.mode === 'cdp' && !tab.viewportOverridden);
    if (viewportChanged) {
      await this.#applyTabViewportSize(tab, target);
    }
    return {
      zoomPercent: this.zoomPercent,
      changed: prevZoom !== targetZoom || viewportChanged,
      viewport: target,
    };
  }

  async setTabViewport(record, modeOrDims) {
    if (typeof modeOrDims === 'string') {
      if (modeOrDims === 'fill') {
        const size = this.resolveTargetViewportSize();
        await record.page.setViewportSize(size);
        record.viewport = { mode: 'fill', width: null, height: null };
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
      height: dims.height,
    };
    return record.viewport;
  }

  async navigateTab(record, targetUrl, timeoutMs = 15_000) {
    const seq = ++record.navSeq;
    record.loading = true;
    record.lastError = null;
    try {
      await record.page.goto(targetUrl, { waitUntil: 'commit', timeout: timeoutMs });
      return { superseded: record.navSeq !== seq };
    } catch (err) {
      if (record.navSeq !== seq) {
        return { superseded: true };
      }
      record.loading = false;
      const msg = err instanceof Error ? err.message.split('\n')[0] : 'Navigation failed';
      record.lastError = msg;
      throw err;
    }
  }

  async stopTabLoading(record) {
    record.navSeq += 1;
    record.loading = false;
    try {
      const cdp = await this.getOrCreateCdpSession(record);
      await cdp.send('Page.stopLoading');
    } catch {
      // Ignore if tab is already idle or closed.
    }
  }

  listTabsCached() {
    const result = [];
    for (const record of this.tabs.values()) {
      let url = record.cachedUrl || 'about:blank';
      try {
        if (!record.page.isClosed()) {
          url = record.page.url() || url;
          record.cachedUrl = url;
        }
      } catch {
        // Ignore transient page state errors.
      }
      result.push({
        id: record.id,
        title: record.cachedTitle || '',
        url,
        active: record.id === this.activeTabId,
        loading: Boolean(record.loading),
        createdByAgent: Boolean(record.createdByAgent),
      });
    }
    return result;
  }

  async listTabs() {
    const result = [];
    for (const record of this.tabs.values()) {
      let title = record.cachedTitle || '';
      let url = record.cachedUrl || 'about:blank';
      try {
        if (!record.page.isClosed()) {
          url = record.page.url() || 'about:blank';
          record.cachedUrl = url;
          if (!title) {
            title = await record.page.title();
            record.cachedTitle = title;
          }
        }
      } catch {
        // Page may be navigating or closing.
      }
      result.push({
        id: record.id,
        title,
        url,
        active: record.id === this.activeTabId,
        loading: Boolean(record.loading),
        createdByAgent: Boolean(record.createdByAgent),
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
      title: newest.cachedTitle || '',
      url: newest.cachedUrl || 'about:blank',
    };
  }

  async getUiState(extra = {}) {
    const active = await this.ensureActiveTab();
    const tabs = this.listTabsCached();
    let canGoBack = false;
    let canGoForward = false;
    let url = active.cachedUrl || 'about:blank';
    const title = active.cachedTitle || '';

    try {
      url = active.page.url() || url;
      active.cachedUrl = url;
      const cdp = await this.getOrCreateCdpSession(active);
      const history = await cdp.send('Page.getNavigationHistory');
      canGoBack = history.currentIndex > 0;
      canGoForward = history.currentIndex < history.entries.length - 1;
    } catch {
      // Ignore transient navigation errors.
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
      display: this.activeDisplay || 'headless',
      ...extra,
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
      context.off('page', this.cdpContextPageHandler);
    }
    if (this.cdpContextCloseHandler && context?.off) {
      context.off('close', this.cdpContextCloseHandler);
    }
    this.cdpContextPageHandler = null;
    this.cdpContextCloseHandler = null;
    this.cdpBrowser = null;
    this.context = null;
    this.tabs.clear();
    this.activeTabId = null;
    // In external CDP mode, release local sessions only and never kill the user's Chrome instance.
    if (context && this.mode !== 'cdp') {
      await context.close().catch(() => undefined);
    }
    await this.#cleanupStagedUploads();
    if (this.mode !== 'cdp') {
      this.#stopXvfb();
    }
  }
}
