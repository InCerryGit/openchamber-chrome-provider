import { connectHost } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';

const POLL_INTERVAL_MS = 1_800;

const host = connectHost();

const chromeBar = document.getElementById('chrome-bar');
const tabStrip = document.getElementById('tab-strip');
const agentFollowBtn = document.getElementById('btn-agent-follow');
const newTabBtn = document.getElementById('btn-new-tab');
const backBtn = document.getElementById('btn-back');
const forwardBtn = document.getElementById('btn-forward');
const reloadBtn = document.getElementById('btn-reload');
const iconReload = document.getElementById('icon-reload');
const iconStop = document.getElementById('icon-stop');
const urlInput = document.getElementById('url-input');
const goBtn = document.getElementById('btn-go');
const copyBtn = document.getElementById('btn-copy');
const iconCopy = document.getElementById('icon-copy');
const iconCopied = document.getElementById('icon-copied');
const imeBtn = document.getElementById('btn-ime');
const inputModeBtn = document.getElementById('btn-input-mode');
const viewportSelect = document.getElementById('viewport-select');
const zoomOutBtn = document.getElementById('btn-zoom-out');
const zoomResetBtn = document.getElementById('btn-zoom-reset');
const zoomInBtn = document.getElementById('btn-zoom-in');
const qualityBtn = document.getElementById('btn-quality');
const downloadsBtn = document.getElementById('btn-downloads');
const downloadsBadge = document.getElementById('downloads-badge');
const fullChromeBtn = document.getElementById('btn-full-chrome');
const moreBtn = document.getElementById('btn-more');

const moreOverlay = document.getElementById('more-overlay');
const moreForwardBtn = document.getElementById('btn-more-forward');
const moreCopyBtn = document.getElementById('btn-more-copy');
const moreViewportSelect = document.getElementById('more-viewport-select');
const moreZoomOutBtn = document.getElementById('btn-more-zoom-out');
const moreZoomResetBtn = document.getElementById('btn-more-zoom-reset');
const moreZoomInBtn = document.getElementById('btn-more-zoom-in');
const moreQualityBtn = document.getElementById('btn-more-quality');
const moreDownloadsBtn = document.getElementById('btn-more-downloads');
const moreFullChromeBtn = document.getElementById('btn-more-full-chrome');
const moreCloseOthersBtn = document.getElementById('btn-more-close-others');
const moreCloseBtn = document.getElementById('btn-more-close');
const moreTabSelect = document.getElementById('more-tab-select');

const downloadsOverlay = document.getElementById('downloads-overlay');
const downloadsSelect = document.getElementById('downloads-select');
const dlSaveBtn = document.getElementById('btn-dl-save');
const dlCopyPathBtn = document.getElementById('btn-dl-copy-path');
const dlClearBtn = document.getElementById('btn-dl-clear');
const dlCloseBtn = document.getElementById('btn-dl-close');
const downloadsHint = document.getElementById('downloads-hint');

const uploadOverlay = document.getElementById('upload-overlay');
const uploadMessage = document.getElementById('upload-message');
const uploadFileInput = document.getElementById('upload-file-input');
const uploadPickBtn = document.getElementById('btn-upload-pick');
const uploadCancelBtn = document.getElementById('btn-upload-cancel');
const uploadHint = document.getElementById('upload-hint');

const errorBanner = document.getElementById('error-banner');
const errorBannerText = document.getElementById('error-banner-text');
const errorDismissBtn = document.getElementById('btn-error-dismiss');

const imeOverlay = document.getElementById('ime-overlay');
const imeInput = document.getElementById('ime-input');
const imeSendBtn = document.getElementById('btn-ime-send');
const imeEnterBtn = document.getElementById('btn-ime-enter');
const imeCloseBtn = document.getElementById('btn-ime-close');

const dialogOverlay = document.getElementById('dialog-overlay');
const dialogTypeEl = document.getElementById('dialog-type');
const dialogMessageEl = document.getElementById('dialog-message');
const dialogPromptInput = document.getElementById('dialog-prompt-input');
const dialogOkBtn = document.getElementById('btn-dialog-ok');
const dialogCancelBtn = document.getElementById('btn-dialog-cancel');

let busy = false;
let currentState = null;
let copyResetTimer = null;
let resizeHintTimer = null;
let lastRenderedActiveTabId = null;
let activeDialogId = null;
let activeChooserId = null;
let dismissedErrorText = '';
let lastDownloadsKey = '';
let lastMoreTabsKey = '';
let supportsServiceBytes = false;

// Incremental tab DOM cache: tabId -> { item, agentTag, titleEl, closeEl }
const tabNodes = new Map();

function formatTabTitle(tab, index) {
  const title = (tab.title || '').trim();
  if (title) return title;
  const url = (tab.url || '').replace(/^https?:\/\//, '');
  if (url && url !== 'about:blank') return url;
  return `新标签页 ${index + 1}`;
}

function formatBytes(size) {
  const n = Number(size);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function setErrorVisual(message) {
  if (message) {
    urlInput.dataset.error = 'true';
    urlInput.title = message;
    if (message !== dismissedErrorText) {
      errorBannerText.textContent = message;
      errorBannerText.title = message;
      errorBanner.dataset.open = 'true';
    }
  } else {
    delete urlInput.dataset.error;
    urlInput.title = '';
    dismissedErrorText = '';
    errorBanner.dataset.open = 'false';
  }
}

async function writeTextToClipboard(text) {
  try {
    if (typeof host.writeClipboard === 'function') {
      await host.writeClipboard(text);
      return true;
    }
  } catch {
    // Fall through to browser clipboard APIs.
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand.
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy') === true;
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function createTabNode(tabId) {
  const item = document.createElement('div');
  item.className = 'tab-item';
  item.role = 'tab';
  item.tabIndex = 0;
  item.dataset.tabId = tabId;

  const dot = document.createElement('span');
  dot.className = 'tab-dot';
  item.appendChild(dot);

  const agentTag = document.createElement('span');
  agentTag.className = 'tab-agent-tag';
  agentTag.textContent = 'AI';
  agentTag.style.display = 'none';
  item.appendChild(agentTag);

  const titleEl = document.createElement('span');
  titleEl.className = 'tab-title';
  item.appendChild(titleEl);

  const closeEl = document.createElement('button');
  closeEl.type = 'button';
  closeEl.className = 'tab-close';
  closeEl.title = '关闭标签页';
  closeEl.textContent = '×';
  closeEl.addEventListener('click', (event) => {
    event.stopPropagation();
    void runAction(() => callService('POST', '/ui/tab/close', { tabId }));
  });
  item.appendChild(closeEl);

  item.addEventListener('click', () => {
    if (currentState?.activeTabId !== tabId) {
      void runAction(() => callService('POST', '/ui/tab/select', { tabId }));
    }
  });
  item.addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || event.key === ' ') && currentState?.activeTabId !== tabId) {
      event.preventDefault();
      void runAction(() => callService('POST', '/ui/tab/select', { tabId }));
    }
  });

  const entry = { item, agentTag, titleEl, closeEl };
  tabNodes.set(tabId, entry);
  return entry;
}

function renderTabs(tabs, activeTabId) {
  const canClose = tabs.length > 1;
  const aliveIds = new Set(tabs.map((tab) => tab.id));

  for (const [id, entry] of [...tabNodes.entries()]) {
    if (!aliveIds.has(id)) {
      entry.item.remove();
      tabNodes.delete(id);
    }
  }

  let activeNode = null;
  tabs.forEach((tab, index) => {
    const isActive = tab.id === activeTabId;
    const label = formatTabTitle(tab, index);
    const entry = tabNodes.get(tab.id) ?? createTabNode(tab.id);

    const activeStr = isActive ? 'true' : 'false';
    const loadingStr = tab.loading ? 'true' : 'false';
    const agentStr = tab.createdByAgent ? 'true' : 'false';
    if (entry.item.dataset.active !== activeStr) {
      entry.item.dataset.active = activeStr;
    }
    if (entry.item.dataset.loading !== loadingStr) {
      entry.item.dataset.loading = loadingStr;
    }
    if (entry.item.dataset.agent !== agentStr) {
      entry.item.dataset.agent = agentStr;
    }

    const tooltip = tab.url && tab.url !== 'about:blank' ? `${label}\n${tab.url}` : label;
    if (entry.item.title !== tooltip) {
      entry.item.title = tooltip;
    }
    if (entry.titleEl.textContent !== label) {
      entry.titleEl.textContent = label;
    }

    const showAgentTag = Boolean(tab.createdByAgent);
    const desiredAgentDisplay = showAgentTag ? '' : 'none';
    if (entry.agentTag.style.display !== desiredAgentDisplay) {
      entry.agentTag.style.display = desiredAgentDisplay;
    }

    const desiredCloseDisplay = canClose ? '' : 'none';
    if (entry.closeEl.style.display !== desiredCloseDisplay) {
      entry.closeEl.style.display = desiredCloseDisplay;
    }
    entry.closeEl.setAttribute('aria-label', `关闭 ${label}`);

    const currentAtIndex = tabStrip.children[index];
    if (currentAtIndex !== entry.item) {
      tabStrip.insertBefore(entry.item, currentAtIndex || null);
    }

    if (isActive) {
      activeNode = entry.item;
    }
  });

  if (activeNode && activeTabId !== lastRenderedActiveTabId) {
    activeNode.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  lastRenderedActiveTabId = activeTabId ?? null;
}

function renderMoreTabs(tabs, activeTabId) {
  const key = tabs.map((t, i) => `${t.id}:${formatTabTitle(t, i)}`).join('|') + `@${activeTabId}`;
  if (key === lastMoreTabsKey) {
    return;
  }
  lastMoreTabsKey = key;
  moreTabSelect.innerHTML = '';
  tabs.forEach((tab, index) => {
    const opt = document.createElement('option');
    opt.value = tab.id;
    const prefix = tab.createdByAgent ? '[AI] ' : '';
    const title = formatTabTitle(tab, index);
    opt.textContent = `${prefix}${title}`;
    opt.selected = tab.id === activeTabId;
    moreTabSelect.appendChild(opt);
  });
}

function getSelectedDownload() {
  const list = Array.isArray(currentState?.downloads) ? currentState.downloads : [];
  if (list.length === 0) return null;
  const selectedId = downloadsSelect.value;
  return list.find((d) => d.id === selectedId) ?? list[0];
}

function updateDownloadHint() {
  const item = getSelectedDownload();
  if (!item) {
    downloadsHint.textContent = '暂无下载记录';
    dlSaveBtn.disabled = true;
    dlCopyPathBtn.disabled = true;
    dlClearBtn.disabled = true;
    return;
  }
  dlClearBtn.disabled = false;
  dlSaveBtn.disabled = item.state !== 'completed';
  dlCopyPathBtn.disabled = !item.path;
  if (item.state === 'in_progress') {
    downloadsHint.textContent = `正在下载 ${item.filename}…`;
  } else if (item.state === 'failed') {
    downloadsHint.textContent = `下载失败：${item.error || '未知错误'}`;
  } else {
    downloadsHint.textContent = `已保存至宿主机：${item.path}（若浏览器沙箱拦截本地保存，可点击「复制路径」）`;
    downloadsHint.title = item.path;
  }
}

function renderDownloadsState(downloads) {
  const list = Array.isArray(downloads) ? downloads : [];
  if (list.length > 0) {
    downloadsBadge.style.display = '';
    downloadsBadge.textContent = String(list.length);
    moreDownloadsBtn.textContent = `下载 (${list.length})`;
  } else {
    downloadsBadge.style.display = 'none';
    moreDownloadsBtn.textContent = '下载';
  }

  const key = list.map((d) => `${d.id}:${d.state}:${d.size}:${d.filename}`).join('|');
  if (key !== lastDownloadsKey) {
    lastDownloadsKey = key;
    const prevSelected = downloadsSelect.value;
    downloadsSelect.innerHTML = '';
    if (list.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '暂无下载文件';
      downloadsSelect.appendChild(opt);
    } else {
      for (const item of list) {
        const opt = document.createElement('option');
        opt.value = item.id;
        const stateText = item.state === 'completed'
          ? formatBytes(item.size)
          : item.state === 'in_progress'
            ? '下载中…'
            : '失败';
        opt.textContent = `${item.filename} (${stateText})`;
        downloadsSelect.appendChild(opt);
      }
      if (prevSelected && list.some((d) => d.id === prevSelected)) {
        downloadsSelect.value = prevSelected;
      }
    }
  }
  updateDownloadHint();
}

function renderUploadOverlay(chooser) {
  if (!chooser) {
    activeChooserId = null;
    uploadOverlay.dataset.open = 'false';
    uploadFileInput.value = '';
    return;
  }
  activeChooserId = chooser.id;
  uploadFileInput.multiple = Boolean(chooser.multiple);
  uploadMessage.textContent = chooser.multiple
    ? '网页请求上传文件（支持多选）'
    : '网页请求上传本地文件';
  uploadOverlay.dataset.open = 'true';
}

function renderDialogOverlay(dialog) {
  if (!dialog) {
    activeDialogId = null;
    dialogOverlay.dataset.open = 'false';
    dialogPromptInput.style.display = 'none';
    dialogPromptInput.value = '';
    return;
  }

  const isNewDialog = activeDialogId !== dialog.id;
  activeDialogId = dialog.id;
  dialogOverlay.dataset.open = 'true';

  const typeLabelMap = {
    alert: '提示',
    confirm: '确认',
    prompt: '输入',
    beforeunload: '离开页面',
  };
  dialogTypeEl.textContent = typeLabelMap[dialog.type] || '对话框';
  dialogMessageEl.textContent = dialog.message || '页面请求确认';
  dialogMessageEl.title = dialog.message || '';

  const isPrompt = dialog.type === 'prompt';
  const isAlert = dialog.type === 'alert';
  dialogPromptInput.style.display = isPrompt ? '' : 'none';
  dialogCancelBtn.style.display = isAlert ? 'none' : '';

  if (isNewDialog) {
    if (isPrompt) {
      dialogPromptInput.value = dialog.defaultValue || '';
      dialogPromptInput.focus();
      dialogPromptInput.select();
    } else {
      dialogOkBtn.focus();
    }
  }
}

function renderState(state) {
  const isLoading = Boolean(busy || state?.loading);
  chromeBar.dataset.loading = isLoading ? 'true' : 'false';
  goBtn.disabled = busy;
  newTabBtn.disabled = busy;
  imeBtn.disabled = busy;
  inputModeBtn.disabled = busy;
  viewportSelect.disabled = busy;
  zoomOutBtn.disabled = busy;
  zoomResetBtn.disabled = busy;
  zoomInBtn.disabled = busy;
  moreZoomOutBtn.disabled = busy;
  moreZoomResetBtn.disabled = busy;
  moreZoomInBtn.disabled = busy;
  qualityBtn.disabled = busy;
  moreBtn.disabled = busy;

  iconReload.style.display = isLoading ? 'none' : '';
  iconStop.style.display = isLoading ? '' : 'none';
  reloadBtn.title = isLoading ? '停止加载' : '刷新';
  reloadBtn.setAttribute('aria-label', isLoading ? 'Stop loading' : 'Reload');

  if (!state || typeof state !== 'object') {
    backBtn.disabled = true;
    forwardBtn.disabled = true;
    moreForwardBtn.disabled = true;
    copyBtn.disabled = true;
    moreCopyBtn.disabled = true;
    moreCloseOthersBtn.disabled = true;
    agentFollowBtn.dataset.visible = 'false';
    renderDialogOverlay(null);
    renderUploadOverlay(null);
    renderDownloadsState([]);
    return;
  }
  currentState = state;

  backBtn.disabled = busy || !state.canGoBack;
  forwardBtn.disabled = busy || !state.canGoForward;
  moreForwardBtn.disabled = busy || !state.canGoForward;
  const canCopy = Boolean(state.url && state.url !== 'about:blank');
  copyBtn.disabled = !canCopy;
  moreCopyBtn.disabled = !canCopy;

  if (document.activeElement !== urlInput) {
    urlInput.value = state.url && state.url !== 'about:blank' ? state.url : '';
  }

  if (state.lastError) {
    setErrorVisual(state.lastError);
  } else if (!busy) {
    setErrorVisual('');
  }

  if (state.viewportMode) {
    if (viewportSelect.value !== state.viewportMode) {
      viewportSelect.value = state.viewportMode;
    }
    if (moreViewportSelect.value !== state.viewportMode) {
      moreViewportSelect.value = state.viewportMode;
    }
  }

  const isScrollMode = state.inputMode === 'scroll';
  inputModeBtn.textContent = isScrollMode ? '滚动' : '拖拽';
  inputModeBtn.dataset.active = isScrollMode ? 'true' : 'false';
  inputModeBtn.title = isScrollMode
    ? '当前：触控滚动模式（滑动滚动页面，轻点触发点击；点击切换拖拽）'
    : '当前：鼠标拖拽模式（点击切换手机触控滚动模式）';

  const isHd = state.quality === 'hd';
  qualityBtn.textContent = isHd ? '高清' : '流畅';
  qualityBtn.dataset.active = isHd ? 'true' : 'false';
  qualityBtn.title = isHd ? '当前：高清画质 (点击切换流畅)' : '当前：流畅画质 (点击切换高清)';
  moreQualityBtn.textContent = isHd ? '高清' : '流畅';
  moreQualityBtn.dataset.active = isHd ? 'true' : 'false';

  const zoom = Number.isFinite(Number(state.zoomPercent)) ? Math.round(Number(state.zoomPercent)) : 100;
  const zoomLabel = `${zoom}%`;
  const zoomActive = zoom !== 100 ? 'true' : 'false';
  zoomResetBtn.textContent = zoomLabel;
  zoomResetBtn.dataset.active = zoomActive;
  zoomResetBtn.disabled = busy;
  zoomOutBtn.disabled = busy || zoom <= 50;
  zoomInBtn.disabled = busy || zoom >= 200;
  moreZoomResetBtn.textContent = zoomLabel;
  moreZoomResetBtn.dataset.active = zoomActive;
  moreZoomResetBtn.disabled = busy;
  moreZoomOutBtn.disabled = busy || zoom <= 50;
  moreZoomInBtn.disabled = busy || zoom >= 200;

  const unseen = state.unseenAgentTab;
  if (unseen && unseen.id && unseen.id !== state.activeTabId) {
    agentFollowBtn.dataset.visible = 'true';
    agentFollowBtn.dataset.tabId = unseen.id;
    agentFollowBtn.title = `Agent 打开了新标签：${unseen.title || unseen.url}（点击切换）`;
  } else {
    agentFollowBtn.dataset.visible = 'false';
    delete agentFollowBtn.dataset.tabId;
  }

  const tabs = Array.isArray(state.tabs) ? state.tabs : [];
  moreCloseOthersBtn.disabled = busy || tabs.length <= 1;

  const modeLabel = state.mode === 'cdp'
    ? `CDP Chrome (${state.cdpTarget || 'external'})`
    : 'Local Chrome';
  moreBtn.title = `更多操作与标签列表 · ${modeLabel}`;

  const viewerUrl = typeof state.viewerUrl === 'string' && state.viewerUrl ? state.viewerUrl : '';
  fullChromeBtn.style.display = viewerUrl ? '' : 'none';
  moreFullChromeBtn.style.display = viewerUrl ? '' : 'none';
  if (viewerUrl) {
    fullChromeBtn.title = `在新窗口打开完整 Chrome (${viewerUrl}) · ${modeLabel}`;
    moreFullChromeBtn.title = `在新窗口打开完整 Chrome (${viewerUrl})`;
  }

  renderTabs(tabs, state.activeTabId);
  renderMoreTabs(tabs, state.activeTabId);
  renderDownloadsState(state.downloads);
  renderUploadOverlay(state.pendingFileChooser || null);
  renderDialogOverlay(state.pendingDialog || null);
}

async function callService(method, path, body) {
  const res = await host.serviceRequest({
    method,
    path,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let parsed = null;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    parsed = null;
  }
  if (res.status >= 200 && res.status < 300) {
    return parsed;
  }
  if (parsed?.state) {
    renderState(parsed.state);
  }
  throw new Error(parsed?.error || `HTTP ${res.status}`);
}

async function refreshState() {
  if (busy || document.hidden) {
    return;
  }
  try {
    const state = await callService('GET', '/ui/state');
    renderState(state);
  } catch {
    // Service may be starting or not yet granted.
  }
}

async function sendPanelViewportHint() {
  const width = Math.round(window.innerWidth);
  const dpr = window.devicePixelRatio || 1;
  if (!Number.isFinite(width) || width < 240) {
    return;
  }
  try {
    await callService('POST', '/ui/viewport', { hintWidth: width, dpr });
  } catch {
    // Best-effort hint before host sends explicit /surface/resize.
  }
}

async function runAction(fn, { onSuccess } = {}) {
  if (busy) return;
  busy = true;
  setErrorVisual('');
  renderState(currentState);
  try {
    const state = await fn();
    if (state && typeof state === 'object' && Array.isArray(state.tabs)) {
      renderState(state);
    }
    onSuccess?.(state);
  } catch (err) {
    const message = err instanceof Error ? err.message : '操作失败';
    setErrorVisual(message);
    void host.toast({ kind: 'error', message }).catch(() => undefined);
  } finally {
    busy = false;
    renderState(currentState);
  }
}

function navigateToInput() {
  const target = urlInput.value.trim();
  if (!target) {
    urlInput.focus();
    return;
  }
  urlInput.blur();
  void runAction(() => callService('POST', '/ui/navigate', { url: target }));
}

async function copyCurrentUrl() {
  const url = currentState?.url;
  if (!url || url === 'about:blank') return;

  const copied = await writeTextToClipboard(url);
  if (copied) {
    iconCopy.style.display = 'none';
    iconCopied.style.display = '';
    clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      iconCopy.style.display = '';
      iconCopied.style.display = 'none';
    }, 1_400);
    void host.toast({ kind: 'success', message: '已复制当前网址' }).catch(() => undefined);
  } else {
    void host.toast({ kind: 'error', message: '复制失败：当前环境不允许写入剪贴板' }).catch(() => undefined);
  }
}

function closeTransientOverlays() {
  moreOverlay.dataset.open = 'false';
  downloadsOverlay.dataset.open = 'false';
  closeImeOverlay();
}

async function saveSelectedDownload() {
  const item = getSelectedDownload();
  if (!item || item.state !== 'completed') return;
  if (!supportsServiceBytes) {
    const copied = item.path ? await writeTextToClipboard(item.path) : false;
    void host.toast({
      kind: 'info',
      message: copied
        ? `当前宿主不支持二进制下载传输，已复制宿主机路径：${item.path}`
        : `文件已保存至宿主机：${item.path}`,
    }).catch(() => undefined);
    return;
  }

  dlSaveBtn.disabled = true;
  try {
    const res = await host.serviceRequest({
      method: 'GET',
      path: `/ui/downloads/${encodeURIComponent(item.id)}`,
      responseType: 'bytes',
    });
    if (res.status < 200 || res.status >= 300 || !(res.bytes instanceof Uint8Array)) {
      throw new Error(`HTTP ${res.status}`);
    }
    // Note: OpenChamber's guest iframe currently uses sandbox="allow-scripts" without allow-downloads,
    // so programmatic <a download> may be blocked by the browser. We attempt it and inform the user honestly.
    const blob = new Blob([res.bytes], { type: 'application/octet-stream' });
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = item.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5_000);
    void host.toast({
      kind: 'info',
      message: `已触发下载「${item.filename}」。若浏览器沙箱未弹出保存，请点「复制路径」从宿主机取回。`,
    }).catch(() => undefined);
  } catch (err) {
    const message = err instanceof Error ? err.message : '读取下载文件失败';
    void host.toast({ kind: 'error', message }).catch(() => undefined);
  } finally {
    updateDownloadHint();
  }
}

async function copySelectedDownloadPath() {
  const item = getSelectedDownload();
  if (!item?.path) return;
  const copied = await writeTextToClipboard(item.path);
  void host.toast({
    kind: copied ? 'success' : 'error',
    message: copied ? `已复制路径：${item.path}` : '复制路径失败',
  }).catch(() => undefined);
}

async function uploadSelectedFiles(fileList) {
  const chooserId = activeChooserId;
  const files = Array.from(fileList || []);
  if (!chooserId || files.length === 0) return;

  uploadPickBtn.disabled = true;
  uploadCancelBtn.disabled = true;
  uploadHint.textContent = `正在上传 ${files.length} 个文件…`;
  try {
    let lastState = null;
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const isLast = i === files.length - 1;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (supportsServiceBytes) {
        const res = await host.serviceRequest({
          method: 'POST',
          path: '/ui/upload',
          query: {
            chooserId,
            name: file.name || 'upload.bin',
            finish: isLast ? '1' : '0',
          },
          bytes,
        });
        if (res.status < 200 || res.status >= 300) {
          throw new Error(`上传失败 (HTTP ${res.status})`);
        }
        try {
          lastState = JSON.parse(res.body);
        } catch {
          lastState = null;
        }
      } else {
        // Fallback for older hosts without binary serviceBytes: base64 JSON for small files.
        let binary = '';
        for (let b = 0; b < bytes.length; b += 1) {
          binary += String.fromCharCode(bytes[b]);
        }
        lastState = await callService('POST', '/ui/upload', {
          id: chooserId,
          files: [{ name: file.name || 'upload.bin', contentBase64: btoa(binary) }],
        });
        break;
      }
    }
    if (lastState && Array.isArray(lastState.tabs)) {
      renderState(lastState);
    } else {
      await refreshState();
    }
    void host.toast({ kind: 'success', message: `已上传 ${files.length} 个文件` }).catch(() => undefined);
  } catch (err) {
    const message = err instanceof Error ? err.message : '上传文件失败';
    void host.toast({ kind: 'error', message }).catch(() => undefined);
  } finally {
    uploadFileInput.value = '';
    uploadPickBtn.disabled = false;
    uploadCancelBtn.disabled = false;
    uploadHint.textContent = '选择本地文件后将传至远程 Chrome 表单（单文件上限 64 MiB）';
  }
}

function openImeOverlay() {
  imeOverlay.dataset.open = 'true';
  imeInput.value = '';
  imeInput.focus();
}

function closeImeOverlay() {
  imeInput.value = '';
  imeOverlay.dataset.open = 'false';
}

async function sendImeText(submit) {
  const text = imeInput.value;
  if (!text && !submit) {
    closeImeOverlay();
    return;
  }
  imeSendBtn.disabled = true;
  imeEnterBtn.disabled = true;
  try {
    await callService('POST', '/ui/type', { text, submit });
    closeImeOverlay();
  } catch (err) {
    const message = err instanceof Error ? err.message : '发送文字失败';
    void host.toast({ kind: 'error', message }).catch(() => undefined);
  } finally {
    imeSendBtn.disabled = false;
    imeEnterBtn.disabled = false;
  }
}

async function openFullChromeViewer() {
  const url = typeof currentState?.viewerUrl === 'string' ? currentState.viewerUrl.trim() : '';
  if (!url) {
    return;
  }
  closeMoreOverlay();
  try {
    if (typeof host.openUrl === 'function') {
      await host.openUrl(url);
      return;
    }
  } catch {
    // Fall through to window.open / clipboard fallback.
  }
  try {
    const popup = window.open(url, '_blank', 'noopener,noreferrer');
    if (popup) {
      return;
    }
  } catch {
    // Blocked by iframe sandbox; fall through to clipboard fallback.
  }
  const copied = await writeTextToClipboard(url);
  void host.toast({
    kind: copied ? 'info' : 'error',
    message: copied ? `已复制完整 Chrome 地址：${url}` : `请手动打开：${url}`,
  }).catch(() => undefined);
}

async function resolveCurrentDialog(accept) {
  if (!activeDialogId) return;
  const dialogId = activeDialogId;
  const promptText = dialogPromptInput.style.display !== 'none' ? dialogPromptInput.value : undefined;
  await runAction(() =>
    callService('POST', '/ui/dialog', {
      id: dialogId,
      accept,
      ...(promptText !== undefined ? { promptText } : {}),
    }),
  );
}

// Note: OpenChamber renders guest panels inside <iframe sandbox="allow-scripts"> without allow-forms,
// so native <form> submit is blocked. Handle Enter, Escape and Go button directly.
urlInput.addEventListener('focus', () => {
  urlInput.select();
});

urlInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    navigateToInput();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    urlInput.value = currentState?.url && currentState.url !== 'about:blank' ? currentState.url : '';
    urlInput.blur();
  }
});

urlInput.addEventListener('input', () => {
  setErrorVisual('');
});

goBtn.addEventListener('click', () => {
  navigateToInput();
});

backBtn.addEventListener('click', () => {
  void runAction(() => callService('POST', '/ui/nav', { action: 'back' }));
});

forwardBtn.addEventListener('click', () => {
  void runAction(() => callService('POST', '/ui/nav', { action: 'forward' }));
});

reloadBtn.addEventListener('click', () => {
  const isLoading = Boolean(busy || currentState?.loading);
  if (isLoading) {
    void callService('POST', '/ui/nav', { action: 'stop' })
      .then((state) => renderState(state))
      .catch(() => undefined);
    return;
  }
  void runAction(() => callService('POST', '/ui/nav', { action: 'reload' }));
});

copyBtn.addEventListener('click', () => {
  void copyCurrentUrl();
});

imeBtn.addEventListener('click', () => {
  closeTransientOverlays();
  openImeOverlay();
});

imeSendBtn.addEventListener('click', () => {
  void sendImeText(false);
});

imeEnterBtn.addEventListener('click', () => {
  void sendImeText(true);
});

imeCloseBtn.addEventListener('click', () => {
  closeImeOverlay();
});

imeInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    void sendImeText(Boolean(event.shiftKey));
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeImeOverlay();
  }
});

inputModeBtn.addEventListener('click', () => {
  const next = currentState?.inputMode === 'scroll' ? 'drag' : 'scroll';
  void runAction(() => callService('POST', '/ui/input-mode', { mode: next }));
});

function triggerZoom(action) {
  void runAction(() => callService('POST', '/ui/zoom', { action }));
}

function isEditableElement(el) {
  if (!el || !(el instanceof HTMLElement)) {
    return false;
  }
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
}

viewportSelect.addEventListener('change', () => {
  const mode = viewportSelect.value;
  void runAction(() => callService('POST', '/ui/viewport', { mode }));
});

zoomOutBtn.addEventListener('click', () => {
  triggerZoom('out');
});

zoomResetBtn.addEventListener('click', () => {
  triggerZoom('reset');
});

zoomInBtn.addEventListener('click', () => {
  triggerZoom('in');
});

moreZoomOutBtn.addEventListener('click', () => {
  triggerZoom('out');
});

moreZoomResetBtn.addEventListener('click', () => {
  triggerZoom('reset');
});

moreZoomInBtn.addEventListener('click', () => {
  triggerZoom('in');
});

qualityBtn.addEventListener('click', () => {
  const next = currentState?.quality === 'hd' ? 'smooth' : 'hd';
  void runAction(() => callService('POST', '/ui/quality', { quality: next }));
});

fullChromeBtn.addEventListener('click', () => {
  void openFullChromeViewer();
});

moreFullChromeBtn.addEventListener('click', () => {
  void openFullChromeViewer();
});

downloadsBtn.addEventListener('click', () => {
  closeTransientOverlays();
  downloadsOverlay.dataset.open = 'true';
  updateDownloadHint();
});

moreBtn.addEventListener('click', () => {
  const wasOpen = moreOverlay.dataset.open === 'true';
  closeTransientOverlays();
  if (!wasOpen) {
    moreOverlay.dataset.open = 'true';
  }
});

moreForwardBtn.addEventListener('click', () => {
  moreOverlay.dataset.open = 'false';
  void runAction(() => callService('POST', '/ui/nav', { action: 'forward' }));
});

moreCopyBtn.addEventListener('click', () => {
  moreOverlay.dataset.open = 'false';
  void copyCurrentUrl();
});

moreViewportSelect.addEventListener('change', () => {
  const mode = moreViewportSelect.value;
  moreOverlay.dataset.open = 'false';
  void runAction(() => callService('POST', '/ui/viewport', { mode }));
});

moreQualityBtn.addEventListener('click', () => {
  const next = currentState?.quality === 'hd' ? 'smooth' : 'hd';
  moreOverlay.dataset.open = 'false';
  void runAction(() => callService('POST', '/ui/quality', { quality: next }));
});

moreDownloadsBtn.addEventListener('click', () => {
  moreOverlay.dataset.open = 'false';
  downloadsOverlay.dataset.open = 'true';
  updateDownloadHint();
});

moreCloseOthersBtn.addEventListener('click', () => {
  moreOverlay.dataset.open = 'false';
  void runAction(() => callService('POST', '/ui/tab/close-others', {}));
});

moreCloseBtn.addEventListener('click', () => {
  moreOverlay.dataset.open = 'false';
});

moreTabSelect.addEventListener('change', () => {
  const tabId = moreTabSelect.value;
  moreOverlay.dataset.open = 'false';
  if (tabId && tabId !== currentState?.activeTabId) {
    void runAction(() => callService('POST', '/ui/tab/select', { tabId }));
  }
});

downloadsSelect.addEventListener('change', () => {
  updateDownloadHint();
});

dlSaveBtn.addEventListener('click', () => {
  void saveSelectedDownload();
});

dlCopyPathBtn.addEventListener('click', () => {
  void copySelectedDownloadPath();
});

dlClearBtn.addEventListener('click', () => {
  void runAction(() => callService('POST', '/ui/downloads/clear', {}));
});

dlCloseBtn.addEventListener('click', () => {
  downloadsOverlay.dataset.open = 'false';
});

uploadPickBtn.addEventListener('click', () => {
  uploadFileInput.click();
});

uploadFileInput.addEventListener('change', () => {
  if (uploadFileInput.files && uploadFileInput.files.length > 0) {
    void uploadSelectedFiles(uploadFileInput.files);
  }
});

uploadCancelBtn.addEventListener('click', () => {
  const chooserId = activeChooserId;
  if (!chooserId) {
    renderUploadOverlay(null);
    return;
  }
  void runAction(() => callService('POST', '/ui/upload/cancel', { id: chooserId }));
});

errorDismissBtn.addEventListener('click', () => {
  dismissedErrorText = errorBannerText.textContent || '';
  errorBanner.dataset.open = 'false';
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (moreOverlay.dataset.open === 'true' || downloadsOverlay.dataset.open === 'true') {
      event.preventDefault();
      closeTransientOverlays();
    }
    return;
  }

  if ((event.ctrlKey || event.metaKey) && !event.altKey && !isEditableElement(event.target)) {
    if (event.key === '=' || event.key === '+') {
      event.preventDefault();
      triggerZoom('in');
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      triggerZoom('out');
    } else if (event.key === '0') {
      event.preventDefault();
      triggerZoom('reset');
    }
  }
});

newTabBtn.addEventListener('click', () => {
  void runAction(() => callService('POST', '/ui/tab/new', {}), {
    onSuccess: () => {
      urlInput.value = '';
      urlInput.focus();
    },
  });
});

agentFollowBtn.addEventListener('click', () => {
  const tabId = agentFollowBtn.dataset.tabId;
  if (!tabId) return;
  void runAction(() => callService('POST', '/ui/tab/select', { tabId }));
});

dialogOkBtn.addEventListener('click', () => {
  void resolveCurrentDialog(true);
});

dialogCancelBtn.addEventListener('click', () => {
  void resolveCurrentDialog(false);
});

dialogPromptInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    void resolveCurrentDialog(true);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    void resolveCurrentDialog(false);
  }
});

window.addEventListener('resize', () => {
  clearTimeout(resizeHintTimer);
  resizeHintTimer = setTimeout(() => {
    void sendPanelViewportHint();
  }, 250);
});

host.onReady((ctx) => {
  supportsServiceBytes = Boolean(ctx?.features?.serviceBytes);
  applyHostReady(ctx, document.documentElement);
  void sendPanelViewportHint().then(() => refreshState());
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    void refreshState();
  }
});

setInterval(() => {
  void refreshState();
}, POLL_INTERVAL_MS);
