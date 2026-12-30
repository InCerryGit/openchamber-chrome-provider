# openchamber-chrome-provider

[English](./README.md) | 简体中文

面向 [OpenChamber](https://github.com/openchamber-ai/openchamber) 的持久化正式版 Chrome 浏览器提供者（Browser Provider）与实时共享画面（Shared Surface）扩展。

在你的 Linux 服务器、WSL2 工作站或 macOS 宿主机上运行真实的 Google Chrome / Chromium，持久化保存 Cookie 与登录态；AI Agent 通过 `openchamber_web` 操作同一浏览器，你也可以随时在电脑或手机的 OpenChamber 面板里实时观看画面并接管鼠标键盘（扫码登录、二次验证、验证码或人工排障），切换设备或本机休眠不丢页面与登录态。

---

## 与 OpenChamber 内置浏览器对比

| 能力 | OpenChamber 内置浏览器 | `openchamber-chrome-provider` |
| --- | --- | --- |
| 浏览器运行位置与状态 | 临时 / 客户端会话 | 宿主机持久化 Chrome Profile（`launchPersistentContext`） |
| 跨设备登录态与标签页 | 易随设备断开丢失 | 持久保存在服务端，切设备/休眠不丢标签与 Cookie |
| 浏览器内核与反风控卫生 | 无头/内置环境 | 正式版 Chrome/Chromium，Linux 私有 `Xvfb` 有头运行，不篡改 `navigator` |
| GPU 硬件加速 | 软件渲染 | 自动探测 WSL2 D3D12（`/dev/dxg`）与 Linux EGL（`/dev/dri/renderD*`），失败自动降级 |
| 手机端与中文输入体验 | 基础画布 | 76px 自适应顶栏（窄屏收纳至「更多」菜单 + ≥34px 触控热区）、本地中文输入条、滚/拖切换、HiDPI DPR 缩放 |
| 对话框 / 文件下载 / 上传 | 能力有限 | 内联 `alert`/`confirm`/`prompt` 处理条、下载列表与宿主机保存、`filechooser` 上传（最高 64 MiB） |
| 敏感字段安全隔离 | 常规 | Agent `snapshot`/`inspect` 与远程剪贴板统一屏蔽密码框、验证码与银行卡敏感字段 |

---

## 架构数据流

```text
+-------------------------------------------------------------------+
| OpenChamber 客户端（电脑 / 手机浏览器）                            |
|  +-----------------------------+  +----------------------------+  |
|  | 76px 顶部工具栏 (panel/)     |  | Shared Surface 实时画布    |  |
|  | 标签、地址栏、输入、滚/拖、更多|  | 实时 JPEG 帧 + 键鼠转发     |  |
|  +-------------+---------------+  +-------------+--------------+  |
+----------------|--------------------------------|-----------------+
                 | host.serviceRequest (/ui/*)    | /surface/{frame,input,resize,control,clipboard}
                 v                                v
+-------------------------------------------------------------------+
| OpenChamber 宿主服务（鉴权、代理、Agent openchamber_web 路由）     |
+----------------|--------------------------------|-----------------+
                 | Bearer Token (127.0.0.1:$PORT) | POST /browser-control
                 v                                v
+-------------------------------------------------------------------+
| openchamber-chrome-provider (service/main.js)                     |
|  - BrowserManager: 持久化 Profile、Xvfb/GPU、标签、对话框、下载/上传|
|  - SurfaceManager: CDP Screencast、409 过期帧拦截、事件合并、多击  |
|  - BrowserActions: 完整实现全部 12 个 BROWSER_CONTROL_ACTIONS      |
+--------------------------------|----------------------------------+
                                 | CDP + Playwright Core
                                 v
+-------------------------------------------------------------------+
| 正式版 Google Chrome / Chromium（磁盘持久化 Profile）              |
+-------------------------------------------------------------------+
```

---

## 系统要求

- **OpenChamber**：`>= 2.12.0`
- **Node.js**：`>= 20`
- **浏览器**：Google Chrome 或 Chromium（自动探测 `google-chrome-stable`、`google-chrome`、`chromium`、`chromium-browser` 及 macOS Google Chrome）
- **可选（Linux / WSL2）**：
  - `xvfb`（`sudo apt install xvfb`）：无需桌面环境即可运行真实有头 Chrome
  - WSL2 Mesa D3D12（`/dev/dxg` + `/dev/dri/renderD*`）或 Linux DRI（`/dev/dri/renderD*`）：自动启用 GPU 渲染加速

---

## 安装与启用

### 1. 克隆并构建

```bash
git clone https://github.com/InCerryGit/openchamber-chrome-provider.git /opt/openchamber-chrome-provider
cd /opt/openchamber-chrome-provider
npm install
npm run build
```

### 2. 在 OpenChamber 中加载扩展

1. 打开 OpenChamber → **Settings → Extensions**。
2. 选择本地目录安装，填入扩展目录路径（例如 `/opt/openchamber-chrome-provider`）。
3. 按提示批准 `service` 与 `exec` 权限。

### 3. 切换默认浏览器 Provider

在 OpenChamber 的 `settings.json` 中配置：

```json
{
  "browserProvider": "chrome-provider"
}
```

刷新页面即可在侧边栏看到 **Chrome** 面板，且 Agent 调用 `openchamber_web` 时会自动路由到该持久化 Chrome。

---

## 环境变量配置

所有配置均为可选，未设置时自动按当前平台选择最佳默认值：

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `OPENCHAMBER_CHROME_BIN` | 自动探测 | 指定 Chrome/Chromium 可执行文件路径（兼容旧版 `CHROME_PATH`）。 |
| `OPENCHAMBER_CHROME_HEADLESS` | `auto` | `auto`（Linux 优先私有 `Xvfb` 或现有 `DISPLAY`，无则无头）、`true`（强制无头）、`false`（强制有头）。 |
| `OPENCHAMBER_CHROME_GPU` | `auto` | `auto`（自动探测 WSL2 D3D12 或 Linux EGL，不可用时自动软件渲染）、`on`、`off`。 |
| `OPENCHAMBER_CHROME_PROXY` | *(无)* | 可选代理地址（如 `http://127.0.0.1:7890`）。 |
| `OPENCHAMBER_CHROME_ARGS` | *(无)* | 附加给 Chrome 的额外启动参数（空白分隔）。 |
| `OPENCHAMBER_CHROME_DEFAULT_URL` | *(空白页)* | 点击新建标签页时自动打开的默认网址。 |
| `OPENCHAMBER_CHROME_MAX_TABS` | `20` | 最大同时打开标签数（范围 `2..100`）。 |
| `TZ` | 宿主机时区（回退 `UTC`） | 浏览器时区。 |

持久化数据目录位于 OpenChamber 传入的 `${OPENCHAMBER_SERVICE_DATA_DIR}`：
- `chrome-profile/`：Chrome 用户数据目录（Cookie、localStorage、登录态）
- `downloads/`：网页下载的文件（安全过滤路径穿越，最多保留 30 条 / 24 小时自动清理）
- `uploads/`：网页上传文件的临时暂存目录（取消或退出时自动清理）

---

## 已知边界说明

1. **帧率与网络 RTT**：OpenChamber Shared Surface 采用单帧 HTTP 长轮询 ACK 机制（`GET /surface/frame?after=<seq>`），实际帧率受客户端到服务端网络 RTT 影响，适合网页交互、看板、扫码登录与排障，不适合 60fps 视频/游戏串流。
2. **无音频流**：Shared Surface 仅传输 JPEG 画面帧，不转发网页音频。
3. **宿主 Iframe 下载沙箱限制**：当前 OpenChamber 扩展面板运行在 `<iframe sandbox="allow-scripts">`（不含 `allow-downloads`）中。尽管服务已实现 `GET /ui/downloads/:id` 二进制读取，浏览器仍可能拦截沙箱内的 `<a download>` 触发。所有下载文件都会安全落盘在宿主机 `${OPENCHAMBER_SERVICE_DATA_DIR}/downloads`，且下载面板提供「复制路径」作为 100% 可用的降级方式。
4. **原生手势与中文输入法**：远程画布无法直接呼出系统级中文输入法选词框或双指缩放；请使用顶栏「输入」浮层输入中文/粘贴文本，使用「拖拽/滚动」切换手机触控滚动。
5. **人机控制权与防误点**：Agent 执行 `browser.*` 动作期间画面会携带 `x-surface-agent-active` 标记；客户端若携带切标签或改视口前的旧帧序号发起点击，服务端会返回 HTTP `409` 拒绝过期输入，避免误点。

---

## 开发、构建与测试

```bash
# 构建 service/main.js 与 panel/main.js
npm run build

# 运行纯逻辑单元测试（Node 原生 node:test，零外部依赖）
npm test

# 一键构建 + 单元测试
npm run verify

# 运行本地离线端到端集成测试（内置 HTTP 测试页，不依赖外网）
npm run test:e2e
```

---

## 开源协议

[MIT](./LICENSE)
