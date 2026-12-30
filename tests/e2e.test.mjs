import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVICE_ENTRY = path.join(REPO_ROOT, 'service', 'main.js');
const TEST_TOKEN = 'e2e-test-secret-token';

function createFixtureServer() {
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>E2E Fixture Page</title>
  <style>
    body { margin: 0; font-family: sans-serif; height: 2600px; }
    #target-btn {
      position: fixed; left: 40px; top: 40px; width: 120px; height: 44px;
      background: #2563eb; color: #fff; border: 0;
    }
    #dbl-box {
      position: fixed; left: 40px; top: 100px; width: 120px; height: 40px;
      background: #0f766e; color: #fff;
    }
    #inputs { position: fixed; left: 40px; top: 160px; display: flex; flex-direction: column; gap: 6px; }
  </style>
</head>
<body>
  <button id="target-btn" type="button">Hit Me</button>
  <div id="dbl-box">Double Click</div>
  <div id="inputs">
    <input id="ime-field" type="text" placeholder="ime" />
    <input id="pwd-field" type="password" value="Secret123!" />
    <input id="otp-field" type="text" autocomplete="one-time-code" value="998877" />
    <a id="dl-link" href="/download/sample.txt" download="sample.txt">Download File</a>
    <input id="file-input" type="file" />
    <button id="confirm-btn" type="button">Confirm</button>
    <button id="prompt-btn" type="button">Prompt</button>
  </div>
  <div id="status"></div>
  <div id="upload-result"></div>
  <script>
    const status = document.getElementById('status');
    const uploadResult = document.getElementById('upload-result');
    const state = { clicks: 0, dblclicks: 0, confirm: '', prompt: '', scrollY: 0 };
    const sync = () => {
      state.scrollY = Math.round(window.scrollY);
      status.textContent = JSON.stringify(state);
    };
    sync();
    window.addEventListener('scroll', sync, { passive: true });
    document.getElementById('target-btn').addEventListener('click', () => {
      state.clicks += 1;
      sync();
    });
    document.getElementById('dbl-box').addEventListener('dblclick', () => {
      state.dblclicks += 1;
      sync();
    });
    document.getElementById('confirm-btn').addEventListener('click', () => {
      state.confirm = String(window.confirm('Proceed with action?'));
      sync();
    });
    document.getElementById('prompt-btn').addEventListener('click', () => {
      state.prompt = String(window.prompt('Enter code:', 'default-val'));
      sync();
    });
    document.getElementById('file-input').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) {
        uploadResult.textContent = 'none';
        return;
      }
      const text = await f.text();
      uploadResult.textContent = f.name + ':' + text;
    });
  </script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    if (req.url === '/download/sample.txt') {
      const body = Buffer.from('Hello from Chrome Provider Download!\n', 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="sample.txt"',
        'Content-Length': String(body.length),
      });
      res.end(body);
      return;
    }
    const body = Buffer.from(html, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(body.length),
    });
    res.end(body);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function getFreePort() {
  const srv = http.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

async function startService(port, dataDir) {
  const proc = spawn(process.execPath, [SERVICE_ENTRY], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      OPENCHAMBER_SERVICE_PORT: String(port),
      OPENCHAMBER_SERVICE_TOKEN: TEST_TOKEN,
      OPENCHAMBER_SERVICE_DATA_DIR: dataDir,
      OPENCHAMBER_CHROME_HEADLESS: 'auto',
      OPENCHAMBER_CHROME_MAX_TABS: '10',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proc.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Service exited early (${proc.exitCode}): ${stderr}`);
    }
    try {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      });
      if (res.ok) {
        return { proc, baseUrl, getStderr: () => stderr };
      }
    } catch {
      // Wait for listen.
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill('SIGTERM');
  throw new Error(`Service did not become healthy in time. stderr: ${stderr}`);
}

async function api(baseUrl, method, urlPath, body, extraHeaders = {}) {
  const headers = {
    Authorization: `Bearer ${TEST_TOKEN}`,
    ...extraHeaders,
  };
  let payload;
  if (body instanceof Uint8Array || Buffer.isBuffer(body)) {
    payload = body;
    headers['Content-Type'] = headers['Content-Type'] || 'application/octet-stream';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: payload,
  });
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    return { status: res.status, headers: res.headers, json: await res.json() };
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, bytes: buf };
}

const NO_MODS = { alt: false, ctrl: false, meta: false, shift: false };

let reqSeq = 1;
function browserCall(baseUrl, action, parameters = {}) {
  return api(baseUrl, 'POST', '/browser-control', {
    requestId: `e2e-req-${reqSeq++}`,
    action,
    parameters,
    context: { directory: null, sessionId: null },
  });
}

test('End-to-end Chrome provider service suite', { timeout: 120_000 }, async (t) => {
  const fixture = await createFixtureServer();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-chrome-e2e-'));
  const port = await getFreePort();
  const svc = await startService(port, dataDir);

  t.after(async () => {
    svc.proc.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5_000);
      svc.proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    await fixture.close();
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  });

  // 1. Auth enforcement on /health
  const unauth = await fetch(`${svc.baseUrl}/health`);
  assert.equal(unauth.status, 401);
  const authHealth = await api(svc.baseUrl, 'GET', '/health');
  assert.equal(authHealth.status, 200);
  assert.equal(authHealth.json.ok, true);

  // 2. Navigate to fixture page & get initial surface frame
  const nav = await api(svc.baseUrl, 'POST', '/ui/navigate', { url: fixture.baseUrl });
  assert.equal(nav.status, 200);
  const tab1Id = nav.json.activeTabId;

  // Apply desktop viewport & DPR hint
  await api(svc.baseUrl, 'POST', '/ui/viewport', { hintWidth: 960, dpr: 2 });
  await api(svc.baseUrl, 'POST', '/surface/resize', { width: 1920, height: 1200 });
  const frame1 = await api(svc.baseUrl, 'GET', '/surface/frame?after=0&wait=5000');
  assert.equal(frame1.status, 200);
  assert.ok(frame1.bytes.length > 500);
  const tab1Seq = Number(frame1.headers.get('x-surface-seq'));
  assert.ok(tab1Seq >= 1);

  // 3. Password / OTP sensitive field isolation
  const snap = await browserCall(svc.baseUrl, 'browser.snapshot', {});
  assert.equal(snap.status, 200);
  assert.equal(snap.json.ok, true);
  const snapStr = JSON.stringify(snap.json);
  assert.ok(!snapStr.includes('Secret123!'), 'snapshot must never leak password value');
  assert.ok(!snapStr.includes('998877'), 'snapshot must never leak one-time-code value');

  const inspectPwd = await browserCall(svc.baseUrl, 'browser.inspect', { selector: '#pwd-field' });
  assert.equal(inspectPwd.status, 200);
  assert.ok(!JSON.stringify(inspectPwd.json).includes('Secret123!'), 'inspect must never leak password');

  // Select text inside password field and verify /surface/clipboard returns empty
  await browserCall(svc.baseUrl, 'browser.click', { selector: '#pwd-field' });
  await api(svc.baseUrl, 'POST', '/surface/input', {
    events: [
      { type: 'key', action: 'down', key: 'a', code: 'KeyA', keyCode: 65, modifiers: { ...NO_MODS, ctrl: true } },
      { type: 'key', action: 'up', key: 'a', code: 'KeyA', keyCode: 65, modifiers: { ...NO_MODS, ctrl: true } },
    ],
  });
  const clip = await api(svc.baseUrl, 'GET', '/surface/clipboard');
  assert.equal(clip.status, 200);
  assert.ok(!clip.json.text.includes('Secret123!'), 'clipboard must never leak password selection');

  // 4. Local IME Chinese text input via POST /ui/type
  await browserCall(svc.baseUrl, 'browser.click', { selector: '#ime-field' });
  const typeRes = await api(svc.baseUrl, 'POST', '/ui/type', { text: '你好世界', submit: false });
  assert.equal(typeRes.status, 200);
  const inspectIme = await browserCall(svc.baseUrl, 'browser.inspect', { selector: '#ime-field' });
  assert.ok(JSON.stringify(inspectIme.json).includes('你好世界'));

  // 5. Coordinate click accuracy (HiDPI DPR=2: 1920x1200 -> 960x600 logical CSS)
  const freshFrame = await api(svc.baseUrl, 'GET', '/surface/frame?after=0&wait=5000');
  const validSeq = Number(freshFrame.headers.get('x-surface-seq'));
  const fw = Number(freshFrame.headers.get('x-surface-width'));
  const fh = Number(freshFrame.headers.get('x-surface-height'));
  // #target-btn is at CSS (40..160, 40..84) -> center (100, 62) in 960x600 viewport
  const clickX = Math.round((100 / 960) * fw);
  const clickY = Math.round((62 / 600) * fh);
  const hitRes = await api(
    svc.baseUrl,
    'POST',
    '/surface/input',
    {
      events: [
        { type: 'pointer', action: 'down', x: clickX, y: clickY, button: 0, buttons: 1, modifiers: NO_MODS },
        { type: 'pointer', action: 'up', x: clickX, y: clickY, button: 0, buttons: 0, modifiers: NO_MODS },
      ],
    },
    { 'x-surface-frame-seq': String(validSeq) },
  );
  assert.equal(hitRes.status, 200);

  // Double-click #dbl-box at CSS center (100, 120)
  const dblX = Math.round((100 / 960) * fw);
  const dblY = Math.round((120 / 600) * fh);
  for (let i = 0; i < 2; i += 1) {
    const r = await api(svc.baseUrl, 'POST', '/surface/input', {
      events: [
        { type: 'pointer', action: 'down', x: dblX, y: dblY, button: 0, buttons: 1, modifiers: NO_MODS },
        { type: 'pointer', action: 'up', x: dblX, y: dblY, button: 0, buttons: 0, modifiers: NO_MODS },
      ],
    });
    assert.equal(r.status, 200);
  }

  const statusAfterClicks = await browserCall(svc.baseUrl, 'browser.inspect', { selector: '#status' });
  const parsedClicks = JSON.parse(statusAfterClicks.json.data.label);
  assert.equal(parsedClicks.clicks, 1);
  assert.equal(parsedClicks.dblclicks, 1);

  // 6. Scroll mode drag-to-scroll & micro-tap click
  const modeRes = await api(svc.baseUrl, 'POST', '/ui/input-mode', { mode: 'scroll' });
  assert.equal(modeRes.status, 200);
  assert.equal(modeRes.json.inputMode, 'scroll');

  await api(svc.baseUrl, 'POST', '/surface/input', {
    events: [
      { type: 'pointer', action: 'down', x: Math.round(fw * 0.5), y: Math.round(fh * 0.7), button: 0, buttons: 1, modifiers: NO_MODS },
      { type: 'pointer', action: 'move', x: Math.round(fw * 0.5), y: Math.round(fh * 0.2), button: 0, buttons: 1, modifiers: NO_MODS },
      { type: 'pointer', action: 'up', x: Math.round(fw * 0.5), y: Math.round(fh * 0.2), button: 0, buttons: 0, modifiers: NO_MODS },
    ],
  });
  await new Promise((r) => setTimeout(r, 150));
  // Micro-tap on #target-btn still clicks
  await api(svc.baseUrl, 'POST', '/surface/input', {
    events: [
      { type: 'pointer', action: 'down', x: clickX, y: clickY, button: 0, buttons: 1, modifiers: NO_MODS },
      { type: 'pointer', action: 'move', x: clickX + 2, y: clickY + 2, button: 0, buttons: 1, modifiers: NO_MODS },
      { type: 'pointer', action: 'up', x: clickX + 2, y: clickY + 2, button: 0, buttons: 0, modifiers: NO_MODS },
    ],
  });
  await api(svc.baseUrl, 'POST', '/ui/input-mode', { mode: 'drag' });

  const afterScrollStatus = await browserCall(svc.baseUrl, 'browser.inspect', { selector: '#status' });
  const parsedScroll = JSON.parse(afterScrollStatus.json.data.label);
  assert.ok(parsedScroll.scrollY > 0, `Expected scrollY > 0, got ${parsedScroll.scrollY}`);
  assert.equal(parsedScroll.clicks, 2);

  // 7. Native confirm & prompt dialogs via /ui/dialog
  void browserCall(svc.baseUrl, 'browser.click', { selector: '#confirm-btn' });
  let pendingDlg = null;
  for (let i = 0; i < 20; i += 1) {
    const st = await api(svc.baseUrl, 'GET', '/ui/state');
    if (st.json.pendingDialog) {
      pendingDlg = st.json.pendingDialog;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(pendingDlg, 'Expected pending confirm dialog');
  assert.equal(pendingDlg.type, 'confirm');
  const resolveDlg = await api(svc.baseUrl, 'POST', '/ui/dialog', {
    id: pendingDlg.id,
    accept: true,
  });
  assert.equal(resolveDlg.status, 200);

  // Also verify prompt dialog with custom text
  void browserCall(svc.baseUrl, 'browser.click', { selector: '#prompt-btn' });
  let pendingPrompt = null;
  for (let i = 0; i < 20; i += 1) {
    const st = await api(svc.baseUrl, 'GET', '/ui/state');
    if (st.json.pendingDialog) {
      pendingPrompt = st.json.pendingDialog;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(pendingPrompt, 'Expected pending prompt dialog');
  assert.equal(pendingPrompt.type, 'prompt');
  const resolvePrompt = await api(svc.baseUrl, 'POST', '/ui/dialog', {
    id: pendingPrompt.id,
    accept: true,
    promptText: 'my-code-42',
  });
  assert.equal(resolvePrompt.status, 200);
  const afterDialogs = await browserCall(svc.baseUrl, 'browser.inspect', { selector: '#status' });
  const parsedDialogs = JSON.parse(afterDialogs.json.data.label);
  assert.equal(parsedDialogs.confirm, 'true');
  assert.equal(parsedDialogs.prompt, 'my-code-42');

  // 8. File download loop: click download link -> /ui/state -> GET /ui/downloads/:id
  await browserCall(svc.baseUrl, 'browser.click', { selector: '#dl-link' });
  let completedDl = null;
  for (let i = 0; i < 30; i += 1) {
    const st = await api(svc.baseUrl, 'GET', '/ui/state');
    const found = st.json.downloads?.find((d) => d.state === 'completed');
    if (found) {
      completedDl = found;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(completedDl, 'Expected completed download');
  assert.equal(completedDl.filename, 'sample.txt');
  const dlBytesRes = await api(svc.baseUrl, 'GET', `/ui/downloads/${encodeURIComponent(completedDl.id)}`);
  assert.equal(dlBytesRes.status, 200);
  assert.equal(dlBytesRes.bytes.toString('utf8'), 'Hello from Chrome Provider Download!\n');

  // 9. File upload (filechooser) loop: click #file-input -> POST /ui/upload (binary) -> verify page read file
  void browserCall(svc.baseUrl, 'browser.click', { selector: '#file-input' });
  let pendingChooser = null;
  for (let i = 0; i < 20; i += 1) {
    const st = await api(svc.baseUrl, 'GET', '/ui/state');
    if (st.json.pendingFileChooser) {
      pendingChooser = st.json.pendingFileChooser;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(pendingChooser, 'Expected pending file chooser');
  const uploadPayload = Buffer.from('uploaded-content-ok', 'utf8');
  const uploadRes = await api(
    svc.baseUrl,
    'POST',
    `/ui/upload?chooserId=${encodeURIComponent(pendingChooser.id)}&name=hello.txt&finish=1`,
    uploadPayload,
  );
  assert.equal(uploadRes.status, 200);
  assert.equal(uploadRes.json.pendingFileChooser, null);
  await new Promise((r) => setTimeout(r, 200));
  const afterUploadStatus = await browserCall(svc.baseUrl, 'browser.inspect', { selector: '#upload-result' });
  assert.equal(afterUploadStatus.json.data.label, 'hello.txt:uploaded-content-ok');

  // 10. Tab switch -> stale frameSeq 409 + close-others
  const newTab = await api(svc.baseUrl, 'POST', '/ui/tab/new', { url: fixture.baseUrl });
  assert.equal(newTab.status, 200);
  assert.notEqual(newTab.json.activeTabId, tab1Id);

  const staleInput = await api(
    svc.baseUrl,
    'POST',
    '/surface/input',
    { events: [{ type: 'pointer', action: 'move', x: 10, y: 10, button: 0, buttons: 0, modifiers: NO_MODS }] },
    { 'x-surface-frame-seq': String(tab1Seq) },
  );
  assert.equal(staleInput.status, 409);

  const closeOthers = await api(svc.baseUrl, 'POST', '/ui/tab/close-others', {});
  assert.equal(closeOthers.status, 200);
  assert.equal(closeOthers.json.tabs.length, 1);

  // 11. Viewer keep-alive (>6.5s) and idle stop after disconnect
  const ac = new AbortController();
  const longPoll = fetch(`${svc.baseUrl}/surface/frame?after=999999&wait=15000`, {
    headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    signal: ac.signal,
  }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 6_500));
  const statsWatching = await api(svc.baseUrl, 'GET', '/ui/stats');
  assert.equal(statsWatching.json.screencastRunning, true, 'screencast must stay running while viewer watches');

  ac.abort();
  await longPoll;
  let stopped = false;
  for (let i = 0; i < 14; i += 1) {
    await new Promise((r) => setTimeout(r, 1_000));
    const st = await api(svc.baseUrl, 'GET', '/ui/stats');
    if (st.json.screencastRunning === false) {
      stopped = true;
      break;
    }
  }
  assert.equal(stopped, true, 'screencast must auto-stop after viewer disconnects');
});
