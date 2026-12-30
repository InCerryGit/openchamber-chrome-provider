import {
  SURFACE_FRAME_WAIT_MS,
  SURFACE_TITLE_MAX,
} from '@openchamber/sdk';
import { isTargetClosedError } from './browser-manager.js';

const IDLE_NO_VIEWER_MS = 8_000;
const IDLE_CHECK_INTERVAL_MS = 1_500;
const POINTER_MOVE_THROTTLE_MS = 16;
const FRAME_HISTORY_MAX = 200;
const MULTI_CLICK_WINDOW_MS = 400;
const MULTI_CLICK_MAX_DIST_PX = 6;
const SCROLL_DRAG_THRESHOLD_PX = 6;
export const TAB_SWITCH_STALE_GUARD_MS = 1_500;

export class StaleInputError extends Error {
  constructor(message = 'Input targets an outdated frame.') {
    super(message);
    this.name = 'StaleInputError';
    this.statusCode = 409;
  }
}

export const SENSITIVE_AUTOCOMPLETE_TOKENS = new Set([
  'current-password',
  'new-password',
  'one-time-code',
  'cc-number',
  'cc-csc',
]);

export function isSensitiveFieldMeta({ tagName = '', type = '', autocomplete = '' } = {}) {
  const tag = String(tagName).toUpperCase();
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
    return false;
  }
  if (tag === 'INPUT' && String(type || 'text').toLowerCase() === 'password') {
    return true;
  }
  const ac = String(autocomplete || '').toLowerCase();
  if (!ac) {
    return false;
  }
  return ac.split(/\s+/).some((token) => SENSITIVE_AUTOCOMPLETE_TOKENS.has(token));
}

export function mapFrameCoords(x, y, frameSize, viewportSize) {
  const vw = Math.max(1, Math.round(viewportSize?.width || 1));
  const vh = Math.max(1, Math.round(viewportSize?.height || 1));
  const fw = frameSize?.width > 0 ? frameSize.width : vw;
  const fh = frameSize?.height > 0 ? frameSize.height : vh;
  const scaleX = vw / fw;
  const scaleY = vh / fh;
  return {
    x: Math.max(0, Math.min(vw, Math.round(x * scaleX))),
    y: Math.max(0, Math.min(vh, Math.round(y * scaleY))),
  };
}

export function isScrollGesture(startX, startY, currentX, currentY, thresholdPx = 6) {
  return Math.hypot(currentX - startX, currentY - startY) > thresholdPx;
}

export function checkFrameSeqStaleness({
  frameSeq,
  activeTabId,
  viewportGen,
  currentEpochFirstSeq,
  frameHistory,
  latestFrame = null,
  lastTabSwitchAt = 0,
  now = Date.now(),
  tabSwitchGuardMs = TAB_SWITCH_STALE_GUARD_MS,
}) {
  if (!Number.isInteger(frameSeq) || frameSeq <= 0) {
    return { frameMeta: latestFrame, needsRefreshFrame: false };
  }

  const inTabSwitchGuard = lastTabSwitchAt > 0 && now - lastTabSwitchAt <= tabSwitchGuardMs;
  const meta = frameHistory?.get(frameSeq);

  if (meta) {
    if (meta.tabId !== activeTabId) {
      if (inTabSwitchGuard) {
        throw new StaleInputError('Input targets a frame from a previous tab.');
      }
      return { frameMeta: latestFrame || meta, needsRefreshFrame: true };
    }
    if (meta.viewportGen !== viewportGen) {
      // Same tab after a viewport resize: map safely with latest frame/viewport and push a refresh frame
      // instead of returning 409 (which OpenChamber's frontend silently drops and could deadlock static views).
      return { frameMeta: latestFrame || meta, needsRefreshFrame: true };
    }
    return { frameMeta: meta, needsRefreshFrame: false };
  }

  const isBeforeCurrentEpoch = currentEpochFirstSeq === 0 || frameSeq < currentEpochFirstSeq;
  if (inTabSwitchGuard && isBeforeCurrentEpoch) {
    throw new StaleInputError('Input targets an outdated frame during tab switch.');
  }
  return { frameMeta: latestFrame, needsRefreshFrame: isBeforeCurrentEpoch };
}

export const QUALITY_PRESETS = {
  smooth: { jpegQuality: 52, everyNthFrame: 1, maxEdge: 960 },
  hd: { jpegQuality: 82, everyNthFrame: 1, maxEdge: 1600 },
};

export function computeScreencastBounds(viewportWidth, viewportHeight, maxEdge) {
  const vw = Math.max(1, Math.round(Number(viewportWidth) || 1));
  const vh = Math.max(1, Math.round(Number(viewportHeight) || 1));
  const limit = Math.round(Number(maxEdge) || 0);
  if (limit <= 0 || Math.max(vw, vh) <= limit) {
    return { maxWidth: vw, maxHeight: vh };
  }
  const scale = limit / Math.max(vw, vh);
  return {
    maxWidth: Math.max(1, Math.round(vw * scale)),
    maxHeight: Math.max(1, Math.round(vh * scale)),
  };
}

const MOUSE_BUTTON_MAP = {
  0: 'left',
  1: 'middle',
  2: 'right',
  3: 'back',
  4: 'forward',
};

const KEY_CODE_FALLBACK = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Shift: 16,
  Control: 17,
  Alt: 18,
  Pause: 19,
  CapsLock: 20,
  Escape: 27,
  ' ': 32,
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
  F12: 123,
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
  if (typeof event.keyCode === 'number' && Number.isInteger(event.keyCode)) {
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
    return undefined;
  }
  const lower = event.key.toLowerCase();
  if (lower === 'c') return ['copy'];
  if (lower === 'a') return ['selectAll'];
  if (lower === 'x') return ['cut'];
  if (lower === 'z') return event.modifiers.shift ? ['redo'] : ['undo'];
  return undefined;
}

export function sanitizeHeaderTitle(title) {
  if (!title) return '';
  // HTTP header values in Node must be Latin-1 without control chars.
  return String(title)
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, SURFACE_TITLE_MAX);
}

function readJpegDimensions(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return null;
  }
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    offset += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if (offset + 2 > buf.length) {
      break;
    }
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) {
      break;
    }
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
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
  return (
    Boolean(a?.alt) === Boolean(b?.alt) &&
    Boolean(a?.ctrl) === Boolean(b?.ctrl) &&
    Boolean(a?.meta) === Boolean(b?.meta) &&
    Boolean(a?.shift) === Boolean(b?.shift)
  );
}

function coalesceInputEvents(events, lastMoveSentAt) {
  const out = [];
  let moveTimestamp = lastMoveSentAt;

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev.type === 'pointer' && ev.action === 'move') {
      // Collapse any contiguous run of pointer moves to the latest point.
      let lastMove = ev;
      while (i + 1 < events.length && events[i + 1].type === 'pointer' && events[i + 1].action === 'move') {
        i += 1;
        lastMove = events[i];
      }
      const nextEvent = events[i + 1];
      const now = Date.now();
      // Never drop a move that immediately precedes a click/drag/key event or when dragging with buttons held.
      const mustKeep = Boolean(nextEvent) || lastMove.buttons !== 0 || now - moveTimestamp >= POINTER_MOVE_THROTTLE_MS;
      if (mustKeep) {
        out.push(lastMove);
        moveTimestamp = now;
      }
      continue;
    }

    if (ev.type === 'wheel') {
      // Coalesce consecutive wheel events with identical modifiers into one summed scroll event.
      let deltaX = ev.deltaX;
      let deltaY = ev.deltaY;
      let lastWheel = ev;
      while (
        i + 1 < events.length &&
        events[i + 1].type === 'wheel' &&
        modifiersEqual(events[i + 1].modifiers, ev.modifiers)
      ) {
        i += 1;
        lastWheel = events[i];
        deltaX += lastWheel.deltaX;
        deltaY += lastWheel.deltaY;
      }
      out.push({
        ...lastWheel,
        deltaX,
        deltaY,
      });
      continue;
    }

    out.push(ev);
  }

  return { events: out, lastMoveSentAt: moveTimestamp };
}

export class SurfaceManager {
  constructor(browserManager) {
    this.browserManager = browserManager;
    this.cdp = null;
    this.attachedTabId = null;
    this.screencastListener = null;
    this.screencastRunning = false;

    this.qualityMode = 'smooth';
    this.inputMode = 'drag';

    this.frameSeq = 0;
    this.viewportGen = 0;
    this.currentEpochFirstSeq = 0;
    this.lastTabSwitchAt = 0;
    this.frameHistory = new Map();
    this.latestFrame = null;
    this.waiters = new Set();

    this.activePolls = 0;
    this.lastPollAt = 0;
    this.lastActivityAt = 0;
    this.lastMoveSentAt = 0;
    this.lastClick = { time: 0, x: 0, y: 0, button: -1, count: 0 };
    this.scrollDrag = null;
    this.agentActiveCount = 0;
    this.controlState = { controller: 'none', viewer: undefined };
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
    if (mode !== 'drag' && mode !== 'scroll') {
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
      await this.captureImmediateFrame().catch(() => undefined);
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
      viewer: notice.viewer,
    };
    if (notice.controller !== 'none') {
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
          await this.#startScreencast(tab).catch(() => undefined);
        }
        await this.captureImmediateFrame();
      } catch {
        // Ignore transient navigation or closed-tab errors.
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
      await this.captureImmediateFrame().catch(() => undefined);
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
    await this.browserManager.syncActiveTabViewport().catch(() => undefined);
    if (!this.#hasActiveViewers()) {
      return;
    }
    try {
      const tab = await this.browserManager.ensureActiveTab();
      await this.#startScreencast(tab);
      await this.captureImmediateFrame();
    } catch {
      // Tab may be closing or navigating.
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
      void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => undefined);
      const bytes = Buffer.from(event.data, 'base64');
      if (bytes.length === 0) {
        return;
      }
      if (
        this.browserManager.shouldPreserveExternalViewport() &&
        Number(event.metadata?.deviceWidth) > 0 &&
        Number(event.metadata?.deviceHeight) > 0
      ) {
        tab.nativeViewport = {
          width: Math.round(event.metadata.deviceWidth),
          height: Math.round(event.metadata.deviceHeight),
        };
      }
      const size = this.browserManager.getTabViewportSize(tab);
      const jpegDims = readJpegDimensions(bytes);
      const width = Math.max(1, Math.round(jpegDims?.width || event.metadata?.deviceWidth || size.width));
      const height = Math.max(1, Math.round(jpegDims?.height || event.metadata?.deviceHeight || size.height));
      void this.#publishFrame(tab, bytes, width, height);
    };

    this.screencastListener = listener;
    cdp.on('Page.screencastFrame', listener);

    cdp.once('close', () => {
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
    // Drop frames from a tab that is no longer active to prevent stale frame overwrite during tab switches.
    if (tab.id !== this.browserManager.activeTabId) {
      return null;
    }

    const title = tab.cachedTitle || '';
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
      mime: 'image/jpeg',
      width,
      height,
      title,
      agentActive: this.isAgentActive(),
    };
    this.latestFrame = frame;

    this.frameHistory.set(seq, {
      seq,
      tabId: tab.id,
      viewportGen,
      width,
      height,
    });
    if (this.frameHistory.size > FRAME_HISTORY_MAX) {
      const oldestKey = this.frameHistory.keys().next().value;
      if (oldestKey !== undefined) {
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
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: preset.jpegQuality,
      maxWidth: bounds.maxWidth,
      maxHeight: bounds.maxHeight,
      everyNthFrame: preset.everyNthFrame,
    });
    this.screencastRunning = true;
  }

  async #stopScreencast() {
    if (!this.cdp || !this.screencastRunning) {
      this.screencastRunning = false;
      return;
    }
    this.screencastRunning = false;
    await this.cdp.send('Page.stopScreencast').catch(() => undefined);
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
        cdp.off('Page.screencastFrame', listener);
      }
      if (wasRunning) {
        await cdp.send('Page.stopScreencast').catch(() => undefined);
      }
    }
  }

  async #checkIdleStop() {
    if (!this.screencastRunning) {
      return;
    }
    // Only stop screencast when no viewer is watching; active viewers must keep receiving
    // live updates (QR codes, countdowns, tickers, async loads, animations).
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
    // Avoid passing `clip` to Page.captureScreenshot because clip x/y are document coordinates
    // and would capture the top of the page instead of the current scroll viewport.
    const result = await cdp.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: preset.jpegQuality,
    });
    if (tab.id !== this.browserManager.activeTabId) {
      return null;
    }
    const bytes = Buffer.from(result.data, 'base64');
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
          agentActive: this.isAgentActive(),
        };
      }

      if (after === 0) {
        const immediate = await this.captureImmediateFrame();
        if (immediate) {
          return {
            ...immediate,
            agentActive: this.isAgentActive(),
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
          timer: null,
        };
        const cleanup = () => {
          this.waiters.delete(waiter);
          clearTimeout(waiter.timer);
          req?.off?.('close', onAbort);
        };
        const onAbort = () => {
          cleanup();
          resolve(null);
        };

        waiter.timer = setTimeout(() => {
          cleanup();
          resolve(null);
        }, clampedWait);

        req?.once?.('close', onAbort);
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
      lastTabSwitchAt: this.lastTabSwitchAt,
    });
  }

  #nextClickCount(x, y, button) {
    const now = Date.now();
    const prev = this.lastClick;
    const isConsecutive =
      prev.button === button &&
      now - prev.time <= MULTI_CLICK_WINDOW_MS &&
      Math.hypot(x - prev.x, y - prev.y) <= MULTI_CLICK_MAX_DIST_PX;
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
        // Always push a fresh frame before returning 409 so the client updates shownServiceSeq
        // and cannot get stuck in a permanent 409 deadlock on a static page.
        void this.captureImmediateFrame().catch(() => undefined);
      }
      throw err;
    }

    const { frameMeta, needsRefreshFrame } = resolved;
    if (needsRefreshFrame) {
      void this.captureImmediateFrame().catch(() => undefined);
    }

    const cdp = await this.#ensureCdp(tab);
    if (this.#hasActiveViewers() && !this.screencastRunning) {
      void this.#startScreencast(tab).catch(() => undefined);
    }

    const viewport = this.browserManager.getTabViewportSize(tab);
    const frameSize = {
      width: frameMeta?.width || viewport.width,
      height: frameMeta?.height || viewport.height,
    };
    const toCssCoords = (x, y) => mapFrameCoords(x, y, frameSize, viewport);

    const { events, lastMoveSentAt } = coalesceInputEvents(batch.events, this.lastMoveSentAt);
    this.lastMoveSentAt = lastMoveSentAt;

    for (const event of events) {
      try {
        if (event.type === 'pointer') {
          const { x: cssX, y: cssY } = toCssCoords(event.x, event.y);
          const modifiers = toModifierBitmask(event.modifiers);

          if (this.inputMode === 'scroll') {
            if (event.action === 'down' && event.button === 0) {
              this.scrollDrag = {
                active: true,
                startX: cssX,
                startY: cssY,
                lastX: cssX,
                lastY: cssY,
                scrolled: false,
                button: event.button,
                buttons: event.buttons,
                modifiers,
              };
              continue;
            }
            if (event.action === 'move' && this.scrollDrag?.active) {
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
                  await cdp.send('Input.dispatchMouseEvent', {
                    type: 'mouseWheel',
                    x: cssX,
                    y: cssY,
                    deltaX,
                    deltaY,
                    modifiers,
                  });
                }
              }
              continue;
            }
            if (event.action === 'up' && this.scrollDrag?.active) {
              const drag = this.scrollDrag;
              this.scrollDrag = null;
              if (!drag.scrolled) {
                const clickCount = this.#nextClickCount(cssX, cssY, drag.button);
                const button = MOUSE_BUTTON_MAP[drag.button] ?? 'left';
                await cdp.send('Input.dispatchMouseEvent', {
                  type: 'mousePressed',
                  x: cssX,
                  y: cssY,
                  button,
                  buttons: 1,
                  modifiers,
                  clickCount,
                });
                await cdp.send('Input.dispatchMouseEvent', {
                  type: 'mouseReleased',
                  x: cssX,
                  y: cssY,
                  button,
                  buttons: 0,
                  modifiers,
                  clickCount,
                });
              }
              continue;
            }
          }

          const type =
            event.action === 'down'
              ? 'mousePressed'
              : event.action === 'up'
                ? 'mouseReleased'
                : 'mouseMoved';
          const button = MOUSE_BUTTON_MAP[event.button] ?? 'none';
          let clickCount = 0;
          if (event.action === 'down') {
            clickCount = this.#nextClickCount(cssX, cssY, event.button);
          } else if (event.action === 'up') {
            clickCount = this.lastClick.button === event.button ? Math.max(1, this.lastClick.count) : 1;
          }
          await cdp.send('Input.dispatchMouseEvent', {
            type,
            x: cssX,
            y: cssY,
            button,
            buttons: event.buttons,
            modifiers,
            clickCount,
          });
        } else if (event.type === 'wheel') {
          const { x: wheelX, y: wheelY } = toCssCoords(event.x, event.y);
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: wheelX,
            y: wheelY,
            deltaX: event.deltaX,
            deltaY: event.deltaY,
            modifiers: toModifierBitmask(event.modifiers),
          });
        } else if (event.type === 'key') {
          const modifiers = toModifierBitmask(event.modifiers);
          const keyCode = resolveKeyCode(event);
          const isPrintable =
            event.key.length === 1 && !event.modifiers.ctrl && !event.modifiers.meta && !event.modifiers.alt;

          if (event.action === 'down') {
            const commands = resolveEditCommands(event);
            const payload = {
              type: isPrintable ? 'keyDown' : 'rawKeyDown',
              key: event.key,
              code: event.code,
              windowsVirtualKeyCode: keyCode,
              nativeVirtualKeyCode: keyCode,
              modifiers,
            };
            if (isPrintable) {
              payload.text = event.key;
              payload.unmodifiedText = event.key;
            }
            if (commands) {
              payload.commands = commands;
            }
            await cdp.send('Input.dispatchKeyEvent', payload);
          } else {
            await cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: event.key,
              code: event.code,
              windowsVirtualKeyCode: keyCode,
              nativeVirtualKeyCode: keyCode,
              modifiers,
            });
          }
        } else if (event.type === 'text') {
          await cdp.send('Input.insertText', { text: event.text });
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
      void this.#startScreencast(tab).catch(() => undefined);
    }
    if (text.length > 0) {
      await cdp.send('Input.insertText', { text });
    }
    if (submit) {
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        modifiers: 0,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        modifiers: 0,
      });
    }
  }

  async resize(width, height) {
    const settled = await this.browserManager.applyHostSurfaceResize(width, height);
    if (settled.changed) {
      await this.handleViewportChanged();
    } else if (!this.latestFrame && this.#hasActiveViewers()) {
      await this.captureImmediateFrame().catch(() => undefined);
    }
    return {
      width: settled.width,
      height: settled.height,
    };
  }

  async readClipboard() {
    try {
      const tab = await this.browserManager.ensureActiveTab();
      const text = await tab.page.evaluate(() => {
        const SENSITIVE_AUTOCOMPLETE = new Set([
          'current-password',
          'new-password',
          'one-time-code',
          'cc-number',
          'cc-csc',
        ]);
        const isSensitive = (el) => {
          if (!el || el.nodeType !== 1) return false;
          if (el.tagName === 'INPUT') {
            const type = (el.getAttribute('type') || 'text').toLowerCase();
            if (type === 'password') return true;
          }
          if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            const ac = (el.getAttribute('autocomplete') || '').toLowerCase().trim();
            if (ac) {
              for (const token of ac.split(/\s+/)) {
                if (SENSITIVE_AUTOCOMPLETE.has(token)) return true;
              }
            }
          }
          return false;
        };

        const active = document.activeElement;
        if (isSensitive(active)) {
          return '';
        }
        if (
          active &&
          (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') &&
          typeof active.selectionStart === 'number' &&
          typeof active.selectionEnd === 'number' &&
          active.selectionEnd > active.selectionStart
        ) {
          return String(active.value || '').slice(active.selectionStart, active.selectionEnd);
        }
        return window.getSelection()?.toString() || '';
      });
      return { text: String(text || '') };
    } catch (err) {
      if (isTargetClosedError(err)) {
        return { text: '' };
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
      viewportGen: this.viewportGen,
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
}
