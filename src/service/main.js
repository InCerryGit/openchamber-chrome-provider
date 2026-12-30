import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import {
  BROWSER_PROVIDER_PATH,
  GUEST_SERVICE_BYTES_MAX,
  SURFACE_AGENT_ACTIVE_HEADER,
  SURFACE_CLIPBOARD_PATH,
  SURFACE_CONTROL_PATH,
  SURFACE_FRAME_PATH,
  SURFACE_FRAME_SEQ_HEADER,
  SURFACE_FRAME_WAIT_MS,
  SURFACE_HEIGHT_HEADER,
  SURFACE_INPUT_PATH,
  SURFACE_RESIZE_PATH,
  SURFACE_SEQ_HEADER,
  SURFACE_TEXT_MAX,
  SURFACE_TITLE_HEADER,
  SURFACE_WIDTH_HEADER,
  readBrowserProviderRequest,
  readSurfaceControlNotice,
  readSurfaceInputBatch,
  readSurfaceResizeRequest,
} from '@openchamber/sdk';
import { BrowserManager, normalizeZoomPercent, stepZoomPercent } from './browser-manager.js';
import { handleBrowserAction } from './browser-actions.js';
import { normalizeUserUrl } from './config.js';
import { StaleInputError, SurfaceManager, sanitizeHeaderTitle } from './surface.js';

const MAX_BODY_BYTES = 2 * 1024 * 1024;

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN || '';

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  console.error('OPENCHAMBER_SERVICE_PORT must be a valid TCP port.');
  process.exit(1);
}
if (!token) {
  console.error('OPENCHAMBER_SERVICE_TOKEN must be set.');
  process.exit(1);
}

const expectedAuthBuffer = Buffer.from(`Bearer ${token}`, 'utf8');

function isAuthorized(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') {
    return false;
  }
  const actual = Buffer.from(header, 'utf8');
  if (actual.length !== expectedAuthBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(actual, expectedAuthBuffer);
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBodyBuffer(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('Request body too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readBody(req) {
  const buf = await readBodyBuffer(req, MAX_BODY_BYTES);
  return buf.toString('utf8');
}

function parseJsonBody(raw) {
  if (!raw.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const browserManager = new BrowserManager();
const surfaceManager = new SurfaceManager(browserManager);

function getUiState() {
  return browserManager.getUiState({
    quality: surfaceManager.getQualityMode(),
    inputMode: surfaceManager.getInputMode(),
  });
}

function parseFrameSeqHeader(req) {
  const raw = req.headers[SURFACE_FRAME_SEQ_HEADER];
  if (typeof raw !== 'string' || !raw.trim()) {
    return null;
  }
  const n = Number(raw.trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

const server = http.createServer(async (req, res) => {
  if (!isAuthorized(req)) {
    sendJson(res, 401, { error: 'Unauthorized' });
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
  } catch {
    sendJson(res, 400, { error: 'Invalid request URL' });
    return;
  }

  const { pathname, searchParams } = parsedUrl;
  const method = (req.method || 'GET').toUpperCase();

  try {
    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        mode: browserManager.mode,
        connected: Boolean(browserManager.context),
      });
      return;
    }

    if (method === 'POST' && pathname === BROWSER_PROVIDER_PATH) {
      const raw = await readBody(req);
      const parsed = readBrowserProviderRequest(raw);
      if (!parsed) {
        sendJson(res, 400, { error: 'Invalid browser provider request' });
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

    if (method === 'GET' && pathname === SURFACE_FRAME_PATH) {
      const afterRaw = Number(searchParams.get('after') ?? '0');
      const waitRaw = Number(searchParams.get('wait') ?? String(SURFACE_FRAME_WAIT_MS));
      const after = Number.isFinite(afterRaw) && afterRaw >= 0 ? Math.floor(afterRaw) : 0;
      const waitMs = Number.isFinite(waitRaw) && waitRaw >= 0 ? waitRaw : SURFACE_FRAME_WAIT_MS;

      const frame = await surfaceManager.getFrame({ after, waitMs, req });
      if (res.destroyed || res.writableEnded) {
        return;
      }
      if (!frame) {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      const headers = {
        'Content-Type': frame.mime,
        'Content-Length': String(frame.bytes.length),
        'Cache-Control': 'no-store',
        [SURFACE_SEQ_HEADER]: String(frame.seq),
        [SURFACE_WIDTH_HEADER]: String(frame.width),
        [SURFACE_HEIGHT_HEADER]: String(frame.height),
      };
      const safeTitle = sanitizeHeaderTitle(frame.title);
      if (safeTitle) {
        headers[SURFACE_TITLE_HEADER] = safeTitle;
      }
      if (frame.agentActive) {
        headers[SURFACE_AGENT_ACTIVE_HEADER] = '1';
      }
      res.writeHead(200, headers);
      res.end(frame.bytes);
      return;
    }

    if (method === 'POST' && pathname === SURFACE_INPUT_PATH) {
      const raw = await readBody(req);
      const batch = readSurfaceInputBatch(raw);
      if (!batch) {
        sendJson(res, 400, { error: 'Invalid surface input batch' });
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

    if (method === 'POST' && pathname === SURFACE_CONTROL_PATH) {
      const raw = await readBody(req);
      const notice = readSurfaceControlNotice(raw);
      if (!notice) {
        sendJson(res, 400, { error: 'Invalid surface control notice' });
        return;
      }
      surfaceManager.setControl(notice);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && pathname === SURFACE_RESIZE_PATH) {
      const raw = await readBody(req);
      const resizeReq = readSurfaceResizeRequest(raw);
      if (!resizeReq) {
        sendJson(res, 400, { error: 'Invalid surface resize request' });
        return;
      }
      const settled = await surfaceManager.resize(resizeReq.width, resizeReq.height);
      sendJson(res, 200, settled);
      return;
    }

    if (method === 'GET' && pathname === SURFACE_CLIPBOARD_PATH) {
      const clipboard = await surfaceManager.readClipboard();
      sendJson(res, 200, clipboard);
      return;
    }

    if (method === 'GET' && pathname === '/ui/state') {
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'GET' && pathname === '/ui/stats') {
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
        display: browserManager.activeDisplay || 'headless',
        maxTabs: browserManager.config.maxTabs,
      });
      return;
    }

    if (method === 'POST' && pathname === '/ui/navigate') {
      const payload = parseJsonBody(await readBody(req));
      if (!payload || typeof payload.url !== 'string') {
        sendJson(res, 400, { error: 'Missing url' });
        return;
      }
      let targetUrl;
      try {
        targetUrl = normalizeUserUrl(payload.url);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid url' });
        return;
      }
      if (!targetUrl) {
        sendJson(res, 400, { error: 'Empty url' });
        return;
      }
      const tab = await browserManager.ensureActiveTab();
      try {
        await browserManager.navigateTab(tab, targetUrl, 15_000);
        surfaceManager.notifyContentChanged();
        const state = await getUiState();
        sendJson(res, 200, state);
      } catch (err) {
        surfaceManager.notifyContentChanged();
        const state = await getUiState();
        sendJson(res, 502, {
          error: err instanceof Error ? err.message.split('\n')[0] : 'Navigation failed',
          state,
        });
      }
      return;
    }

    if (method === 'POST' && pathname === '/ui/nav') {
      const payload = parseJsonBody(await readBody(req));
      const action = payload?.action;
      if (action !== 'back' && action !== 'forward' && action !== 'reload' && action !== 'stop') {
        sendJson(res, 400, { error: 'action must be back, forward, reload, or stop' });
        return;
      }
      const tab = await browserManager.ensureActiveTab();
      try {
        if (action === 'stop') {
          await browserManager.stopTabLoading(tab);
        } else if (action === 'back') {
          tab.loading = true;
          tab.lastError = null;
          const response = await tab.page.goBack({ waitUntil: 'commit', timeout: 12_000 });
          if (!response) {
            tab.loading = false;
          }
        } else if (action === 'forward') {
          tab.loading = true;
          tab.lastError = null;
          const response = await tab.page.goForward({ waitUntil: 'commit', timeout: 12_000 });
          if (!response) {
            tab.loading = false;
          }
        } else {
          tab.loading = true;
          tab.lastError = null;
          await tab.page.reload({ waitUntil: 'commit', timeout: 15_000 });
        }
        surfaceManager.notifyContentChanged();
        const state = await getUiState();
        sendJson(res, 200, state);
      } catch (err) {
        tab.loading = false;
        const msg = err instanceof Error ? err.message.split('\n')[0] : `${action} failed`;
        tab.lastError = msg;
        surfaceManager.notifyContentChanged();
        const state = await getUiState();
        sendJson(res, 502, { error: msg, state });
      }
      return;
    }

    if (method === 'POST' && pathname === '/ui/viewport') {
      const payload = parseJsonBody(await readBody(req));
      if (!payload) {
        sendJson(res, 400, { error: 'Invalid viewport payload' });
        return;
      }
      if (typeof payload.mode === 'string') {
        if (payload.mode !== 'auto' && payload.mode !== 'desktop' && payload.mode !== 'mobile') {
          sendJson(res, 400, { error: 'mode must be auto, desktop, or mobile' });
          return;
        }
        await browserManager.setViewportMode(payload.mode);
        await surfaceManager.handleViewportChanged();
      } else if (payload.hintWidth !== undefined || payload.dpr !== undefined) {
        const applied = await browserManager.applyPanelViewportHint(
          payload.hintWidth,
          payload.hintHeight,
          payload.dpr,
        );
        if (applied) {
          await surfaceManager.handleViewportChanged();
        }
      } else {
        sendJson(res, 400, { error: 'Provide mode, hintWidth, or dpr' });
        return;
      }
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'POST' && pathname === '/ui/zoom') {
      const payload = parseJsonBody(await readBody(req));
      if (!payload) {
        sendJson(res, 400, { error: 'Invalid zoom payload' });
        return;
      }
      let targetZoom;
      if (typeof payload.action === 'string') {
        if (payload.action !== 'in' && payload.action !== 'out' && payload.action !== 'reset') {
          sendJson(res, 400, { error: 'action must be in, out, or reset' });
          return;
        }
        targetZoom = stepZoomPercent(browserManager.zoomPercent, payload.action);
      } else if (payload.percent !== undefined && Number.isFinite(Number(payload.percent))) {
        targetZoom = normalizeZoomPercent(payload.percent);
      } else {
        sendJson(res, 400, { error: 'Provide action (in/out/reset) or numeric percent' });
        return;
      }
      await browserManager.setZoomPercent(targetZoom);
      await surfaceManager.handleViewportChanged();
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'POST' && pathname === '/ui/quality') {
      const payload = parseJsonBody(await readBody(req));
      const quality = payload?.quality;
      if (quality !== 'smooth' && quality !== 'hd') {
        sendJson(res, 400, { error: 'quality must be smooth or hd' });
        return;
      }
      await surfaceManager.setQualityMode(quality);
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'POST' && pathname === '/ui/input-mode') {
      const payload = parseJsonBody(await readBody(req));
      const mode = payload?.mode;
      if (mode !== 'drag' && mode !== 'scroll') {
        sendJson(res, 400, { error: 'mode must be drag or scroll' });
        return;
      }
      surfaceManager.setInputMode(mode);
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'POST' && pathname === '/ui/type') {
      const payload = parseJsonBody(await readBody(req));
      if (!payload || typeof payload.text !== 'string') {
        sendJson(res, 400, { error: 'Missing text' });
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

    if (method === 'POST' && pathname === '/ui/dialog') {
      const payload = parseJsonBody(await readBody(req));
      if (!payload || typeof payload.id !== 'string') {
        sendJson(res, 400, { error: 'Missing dialog id' });
        return;
      }
      const handled = await browserManager.resolveDialog(payload.id, {
        accept: payload.accept !== false,
        promptText: typeof payload.promptText === 'string' ? payload.promptText : undefined,
      });
      if (!handled) {
        sendJson(res, 404, { error: 'Dialog not found or already resolved' });
        return;
      }
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'POST' && pathname === '/ui/tab/new') {
      const payload = parseJsonBody(await readBody(req));
      let tab;
      try {
        tab = await browserManager.createTab({ background: false, createdByAgent: false });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to create tab';
        sendJson(res, 409, { error: msg });
        return;
      }
      const requestedUrl =
        typeof payload?.url === 'string' && payload.url.trim()
          ? payload.url
          : browserManager.config.defaultUrl;
      if (requestedUrl) {
        try {
          const targetUrl = normalizeUserUrl(requestedUrl);
          if (targetUrl) {
            await browserManager.navigateTab(tab, targetUrl, 15_000);
          }
        } catch {
          // Keep the newly opened tab even if optional URL fails.
        }
      }
      surfaceManager.notifyContentChanged();
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'POST' && pathname === '/ui/tab/select') {
      const payload = parseJsonBody(await readBody(req));
      if (!payload || typeof payload.tabId !== 'string') {
        sendJson(res, 400, { error: 'Missing tabId' });
        return;
      }
      await browserManager.ensureContext();
      if (!browserManager.setActiveTab(payload.tabId)) {
        sendJson(res, 404, { error: `Unknown tabId "${payload.tabId}"` });
        return;
      }
      await browserManager.syncActiveTabViewport().catch(() => undefined);
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'POST' && pathname === '/ui/tab/close') {
      const payload = parseJsonBody(await readBody(req));
      await browserManager.ensureContext();
      const tabId = typeof payload?.tabId === 'string' ? payload.tabId : browserManager.activeTabId;
      if (!tabId || !(await browserManager.closeTab(tabId))) {
        sendJson(res, 404, { error: 'Tab not found' });
        return;
      }
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'POST' && pathname === '/ui/tab/close-others') {
      const payload = parseJsonBody(await readBody(req));
      await browserManager.ensureContext();
      const keepTabId = typeof payload?.keepTabId === 'string' ? payload.keepTabId : browserManager.activeTabId;
      await browserManager.closeOtherTabs(keepTabId);
      surfaceManager.notifyContentChanged();
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'GET' && pathname.startsWith('/ui/downloads/')) {
      const downloadId = decodeURIComponent(pathname.slice('/ui/downloads/'.length));
      const entry = browserManager.getDownloadById(downloadId);
      if (!entry || entry.state !== 'completed' || !entry.path) {
        sendJson(res, 404, { error: 'Download not found or not yet completed' });
        return;
      }
      const stat = await fs.stat(entry.path).catch(() => null);
      if (!stat || !stat.isFile()) {
        sendJson(res, 404, { error: 'Downloaded file is no longer available on disk' });
        return;
      }
      if (stat.size > GUEST_SERVICE_BYTES_MAX) {
        sendJson(res, 413, {
          error: `File exceeds transfer limit (${Math.round(GUEST_SERVICE_BYTES_MAX / (1024 * 1024))} MiB). Access it directly at: ${entry.path}`,
        });
        return;
      }
      const bytes = await fs.readFile(entry.path);
      const safeHeaderName = entry.filename.replace(/["\\\r\n]/g, '_');
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.length),
        'Content-Disposition': `attachment; filename="${safeHeaderName}"`,
        'Cache-Control': 'no-store',
      });
      res.end(bytes);
      return;
    }

    if (method === 'POST' && pathname === '/ui/downloads/clear') {
      await browserManager.clearDownloads();
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'POST' && pathname === '/ui/upload') {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (contentType.includes('application/json')) {
        const payload = parseJsonBody(await readBody(req));
        const chooserId = payload?.id || payload?.chooserId;
        const files = Array.isArray(payload?.files) ? payload.files : [];
        if (typeof chooserId !== 'string' || !chooserId || files.length === 0) {
          sendJson(res, 400, { error: 'Missing chooserId or files' });
          return;
        }
        try {
          for (const file of files) {
            if (!file || typeof file.name !== 'string' || typeof file.contentBase64 !== 'string') {
              sendJson(res, 400, { error: 'Each file requires name and contentBase64' });
              return;
            }
            const buf = Buffer.from(file.contentBase64, 'base64');
            await browserManager.stageUploadFile(chooserId, file.name, buf);
          }
          await browserManager.commitFileChooser(chooserId);
          surfaceManager.notifyContentChanged();
          const state = await getUiState();
          sendJson(res, 200, state);
        } catch (err) {
          sendJson(res, 404, { error: err instanceof Error ? err.message : 'Upload failed' });
        }
        return;
      }

      const chooserId = searchParams.get('chooserId') || '';
      const filename = searchParams.get('name') || 'upload.bin';
      const finish = searchParams.get('finish') !== '0';
      if (!chooserId) {
        sendJson(res, 400, { error: 'Missing chooserId query parameter' });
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
        sendJson(res, 404, { error: err instanceof Error ? err.message : 'Upload failed' });
      }
      return;
    }

    if (method === 'POST' && pathname === '/ui/upload/cancel') {
      const payload = parseJsonBody(await readBody(req));
      if (!payload || typeof payload.id !== 'string') {
        sendJson(res, 400, { error: 'Missing file chooser id' });
        return;
      }
      await browserManager.cancelFileChooser(payload.id);
      const state = await getUiState();
      sendJson(res, 200, state);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    if (!res.headersSent) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      sendJson(res, status, {
        error: err instanceof Error ? err.message : 'Internal service error',
      });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  const forceExit = setTimeout(() => {
    process.exit(0);
  }, 4_500);
  forceExit.unref?.();

  try {
    await new Promise((resolve) => server.close(() => resolve()));
  } catch {
    // Ignore close errors.
  }
  await surfaceManager.close().catch(() => undefined);
  await browserManager.close().catch(() => undefined);
  process.exit(0);
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

server.listen(port, '127.0.0.1', () => {
  // Ready for /health checks.
});
