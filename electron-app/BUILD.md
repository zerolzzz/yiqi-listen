# 一起听 · Electron 桌面版构建与分发说明

> 目标：产出**单个 NSIS `一起听-Setup-<version>.exe` 安装包**。用户机器上**不预装 Node.js** 也能装上就用。
> 包装的不是网页快捷方式，是真正的 Windows 桌面软件：安装包内自带 `resources/runtime/node.exe`、
> `resources/lan/*`（后端 + 前端静态资源）与 Electron 运行时，启动后由主进程拉起本地 LAN 服务，
> 再用 BrowserWindow 打开 `cinema.html?host=<token>&desktop=1`。

工程根目录：`D:\一起听-源码20261028\electron-app\`（下文所有相对路径都相对它）。
所有 CJK 文本文件均为 **UTF-8 无 BOM**（用 `write`/`edit` 工具或
`[IO.File]::WriteAllText(..., (New-Object Text.UTF8Encoding($false)))` 写入）。
**不要用 `Set-Content -Encoding UTF8`**：PowerShell 5.1 会写 BOM，且把无 BOM 的 UTF-8 当 ANSI 解释，
NSIS 脚本里的中文会乱码。

---

## 1. 从零构建（命令序列）

在本机 `node -v` → `v22.23.1`、`Get-Command node` → `C:\Program Files\nodejs\node.exe` 的环境下验证。

```powershell
# 0) 检查 Node / npm（node:sqlite 要求 Node >= 22.5.0）
node -v
& 'C:\Program Files\nodejs\npm.cmd' -v        # npm 10.9.8

# 1) 进入工程目录
cd 'D:\一起听-源码20261028\electron-app'

# 2) 安装构建依赖（只装 electron / electron-builder，运行时零 npm 依赖）
& 'C:\Program Files\nodejs\npm.cmd' install

# 3) 把本机 node.exe 复制进 runtime/（安装包自带完整 Node 运行时）
pwsh -NoProfile -File .\scripts\copy-node.ps1

# 4) 零依赖生成 256×256 图标（build/icon.png + build/icon.ico）
node .\scripts\make-icon.mjs

# 5) 打包，产出 dist\一起听-Setup-<version>.exe
& 'C:\Program Files\nodejs\npm.cmd' run dist
# 等价于：npx electron-builder --win --x64
```

`package.json` 的 scripts：`start` = `electron .`（开发态直跑）、`dist` = `electron-builder --win --x64`。

### 本机 PowerShell 注意事项（实测）

- 本机执行策略为 `Restricted`，`npm.ps1` 会被拦截：
  `无法加载文件 C:\Program Files\nodejs\npm.ps1，因为在此系统上禁止运行脚本`。
  → 一律用 `& 'C:\Program Files\nodejs\npm.cmd' ...`，或 `npm.cmd install`。
- 本机 `$PSVersionTable.PSVersion` = `5.1.19041.7548`（Windows PowerShell Desktop），
  **PATH 里没有 `pwsh`**（`Get-Command pwsh` 为空）。文档里的 `pwsh ./scripts/copy-node.ps1` 在装了
  PowerShell 7 的机器上可直接跑；本机 5.1 用等价命令：
  ```powershell
  & 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -NoProfile -ExecutionPolicy Bypass -File .\scripts\copy-node.ps1
  ```
  `copy-node.ps1` 写成纯 ASCII，就是为了 5.1 / 7 都能直接跑且不乱码。
- `scripts/make-icon.mjs` 是 ESM（`.mjs`），必须用 `import`，不能用 `require`；只用 `node:fs`、
  `node:path`、`node:url`、`node:zlib` 四个内置模块，零 npm 依赖。

---

## 2. 依赖版本与选择理由

| 包 | 固定版本 | engines | 理由 |
| --- | --- | --- | --- |
| `electron` | `35.7.5` | `node>= 12.20.55` | 35 大系列末版，内置 Chromium / **Node 22**，与本机 Node 22.23.1 一致；`contextBridge` 行为（>=29 起 `ipcRenderer` 不能整块跨桥）已稳定；提供完整的 Windows `BrowserWindow` / `Tray` / 单实例锁 API。 |
| `electron-builder` | `26.18.1` | `node>=14.0.0` | 26 大系列末版，兼容 Node 22；对 `nsis.include`、`multiLanguageInstaller`、`installerLanguages`、`win.artifactName`、Unicode NSIS 3.x 支持完整，能稳定产出单文件 NSIS `*-Setup.exe`。 |

两个版本都用 `npm view <pkg> version` / `npm view <pkg> engines` 核实过，均满足本机 Node 22.23.1。
**写死精确版本而不是 `^`**：保证 `npm install` 后任何人复现出的 Electron 运行时与 NSIS 模板一致。

后端 `lan/server.mjs` 用 `node:sqlite`（`import { DatabaseSync } from "node:sqlite"`，
`server.mjs:10`），要求 Node >= 22.5。本机 v22.23.1 下不加 flag 也能用，只是打印
`(node:XXXX) ExperimentalWarning: SQLite is an experimental feature and might change at any time`。
主进程仍显式传 `--experimental-sqlite`，让老一点的 22.5–22.x 也不会因默认关闭而启动失败；
该警告无害。

---

## 3. 核实过的后端契约（`lan/server.mjs`，5033 行，零 npm 依赖）

### 3.1 读取的全部 `process.env`

| 变量 | `server.mjs` 行 | 行为 | 主进程设置 |
| --- | --- | --- | --- |
| `YIQI_LAN_DATA_DIR` | 32–34 | 设置则 `path.resolve(...)`，否则 `path.join(here,"data")`；随后 `fs.mkdirSync(dataDir,{recursive:true})` | `app.getPath("userData")/lan-data` |
| `YIQI_LAN_PORT` | 37–38 | `Number(...) \|\| 3000`；仅当整数且 `1024..65535` 有效，否则回落 **3000** | `findFreePort()` 拿到的空闲端口 |
| `YIQI_LAN_BIND` | 39–40 | 默认 `"0.0.0.0"`；只接受 `"0.0.0.0"` 或 `net.isIP(...)` 值 | `127.0.0.1`（只对本机桌面客户端开放） |
| `YIQI_LAN_PUBLIC_URL` | 363 | 可选对外 URL，仅影响二维码 / 访客地址 | 不设置 |
| `YIQI_DISABLE_AUTO_POPULAR` | 5015 / 5028 | `="1"` 时关闭启动/定时抓榜（断网测试用） | 不设置（保留在线点歌能力） |

### 3.2 端口、token、探活、关停

- **端口默认值 3000，且 `server.mjs` 自己没有占用回退**：
  `server.mjs:4984` `server.on("error", (error) => { console.error(\`启动失败：${error.message}\`); process.exitCode = 1; });`、
  `server.mjs:4989` `server.listen(port, bindHost, ...)`。
  现有启动器 `installer/cinema.ps1:82-101` 是靠「从 settings.Port 起试 10 个偏移」回退的。
  → 所以 `src/main.js` 自己用 `net.createServer().listen(0,"127.0.0.1")` 取一个内核分配的空闲端口，
  并在 `startBackend()` 里做最多 3 次换端口重试。
- **`host-token.txt` 写在 `YIQI_LAN_DATA_DIR/host-token.txt`**：
  `server.mjs:332-336` `const hostTokenFile = path.join(dataDir, "host-token.txt");`，
  不存在则 `crypto.randomBytes(32).toString("hex")` 生成并以 `mode: 0o600` 写入。
  同目录还有 `yiqi-lan.sqlite`(41)、`audio-cache`(165)、`local-music`(337)、`chat-files`(339)、
  `auto-play.log`(262)。主进程 `readHostToken()` 就在这个目录读，5 秒内重试。
- **探活**：`GET /api/state`（`server.mjs:3841`，无需鉴权）→ `waitForState()` 轮询到 200，超时 20 s。
- **`POST /api/host/shutdown` 存在**（`server.mjs:4148-4158`）：需 `isHost`（`server.mjs:399-402`，
  `x-host-token` 请求头或 `?host=` 查询参数等于 token），返回 `{ok:true}` 后延时 80 ms
  `server.close(() => { try { db.close(); } catch {} process.exit(0); })`。
  → `stopServer()` 先 POST（同时带 `x-host-token` 头与 `?host=`），等 400 ms 再 `child.kill()`，
  并用 `taskkill /PID /T /F` 兜底；`window-all-closed` 与 `before-quit` 都会调用。
- **`--no-open`**：`server.mjs:5003` 只在「没有 `--no-open` 且 `win32`」时才
  `execFile("cmd.exe", ["/c","start","",localUrl])` 弹浏览器。主进程必传 `--no-open`。

### 3.3 随包携带的 lan 文件（`extraResources`）

`server.mjs:12-28` 有 7 个本地相对导入，`server.mjs:30-31` 用 `here/public` 作静态目录：

```
resources/lan/server.mjs
resources/lan/auto-play.mjs
resources/lan/qr-code.mjs
resources/lan/kg-playlist.mjs
resources/lan/lx-source-node.mjs
resources/lan/source-race.mjs
resources/lan/source-preview.mjs
resources/lan/audio-cache.mjs
resources/lan/public/**            （cinema.html / cinema.js / cinema.css / lyrics.js / cinema-assets/* 等）
resources/runtime/node.exe
resources/runtime/LICENSE.npm      （见下方说明）
resources/build/yiqi-window-probe.exe   （原生探针，桌面歌词用；见下方说明）
```

桌面歌词的三项能力（全屏让位 / 亚克力材质 / 主窗关后继续）里，前两项要读
`GetForegroundWindow`、窗口矩形与 DWM 合成属性，这些 Electron 主进程拿不到，
因此配了一个 C# 编译的常驻小探针 `native/window-probe.cs`：编译产物
`build/yiqi-window-probe.exe`（约 9 KB）经 `extraResources` 原样放到
`resources/build/`，走 stdin/stdout 单行协议（`probe`/`monitor`/`material`/
`clear`/`region`/`ping`）。重新编译：`pwsh scripts/make-probe.ps1`。
**它必须走 `extraResources` 而不是 `files`**：`files` 白名单里的东西会被塞进
`app.asar`，而 asar 内的 exe 无法被 `spawn` 执行。`package.json` 的 `build`
块与 `electron-builder.yml` 都已加入这条 `extraResources`。

额外一条：`server.mjs:4964-4966` 对 `/lx-worker.js` 走
`path.resolve(here, "..", "public", "lx-worker.js")`。源码树根 `D:\一起听-源码20261028\public\`
**不存在**，只有 `installer/lan-build/payload/public/lx-worker.js` 与 `portable\public\lx-worker.js`
两份 5901 字节副本。该 worker 只被经典页 `lan/public/app.js:1497 new Worker("/lx-worker.js")` 使用，
`cinema.js` 不用；为了让「经典界面」也能开，配置里把那份副本放到
`resources/public/lx-worker.js`。

---

## 4. 前端与宿主桥接（已逐行核实）

- `lan/public/cinema.html`：加载 `/cinema.css`、`/lyrics.js`、`/cinema.js` 与大量
  `/cinema-assets/*`；`<meta charset="utf-8">`、**无 CSP meta**，页面不画第二条标题栏
  （`cinema.js:1367` 注释「最小化/最大化/关闭全部交给 Windows 系统栏」）。
- URL 必须是 `cinema.html?host=<token>&desktop=1`：`cinema.js:38` 从 `?host=` 取 token，
  `:44 const isHost = Boolean(hostToken);`，无 host 时 `:1626-1628` 直接 bootError
  「请用桌面快捷方式 / 启动器启动…」。`desktop=1` 是约定参数，代码未强校验。
- `cinema.js:72` `let desktopMode = Boolean(window.chrome?.webview);`。

### 4.1 桥接消息格式

网页 → 宿主：`window.chrome.webview.postMessage(JSON.stringify(payload))`
（`cinema.js:137-146` 的 `hostPost()`，发 **JSON 字符串**）：

| payload | 用途 | 主进程处理 |
| --- | --- | --- |
| `{"type":"window","action":"min\|max\|close\|drag","value":true}` | 窗口控制（协议见 `windows-app/CINEMA.md:87-107`） | `win.minimize()` / `maximize`↔`unmaximize` / `close` / 忽略 drag（用系统边框拖动） |
| `{"type":"window","action":"topmost","value":true}` | 置顶 | `win.setAlwaysOnTop(value)`，并回 `window-state` |
| `{"type":"lyrics","action":"toggle\|show\|hide","value":true}` | 桌面歌词 | 本版不另开歌词浮窗，回 `lyrics-state` 让页面状态如实复位（见 4.3） |
| `{"type":"shell","action":"copy-address\|open-classic\|open-admin"}` | 复制地址 / 打开经典界面 / 控制室 | `clipboard.writeText` / `shell.openExternal` 同源 URL |

宿主 → 网页：`{"type":"hello","desktop":true,"classic":false}`、
`{"type":"window-state","maximized":false,"topmost":true}`、
`{"type":"lyrics-state","visible":false}`。`cinema.js:1341-1362` 的 `handleHostMessage`
把字符串 `JSON.parse` 后处理 `window-state`（置顶按钮态）与 `lyrics-state`（歌词按钮态），
并在 `:1363-1364` 同时监听 `window` 与 `window.chrome.webview` 的 `"message"` 事件。

`src/preload.js` 用两次 `contextBridge.exposeInMainWorld`：

- `electronAPI`：`minimize / maximize / close / isMaximized() / getHostInfo() / onWindowState(cb)`，
  全部按 [Electron context-bridge 官方文档](https://www.electronjs.org/docs/latest/api/context-bridge)
  的要求把 `ipcRenderer` 包成函数（>=29.0.0 起 `ipcRenderer` 不能整块跨桥）。
- `chrome.webview`：`postMessage(msg)` → `ipcRenderer.send("host:post", msg)`；
  `addEventListener("message", handler)` → 注册到模块级 `Set`，由
  `ipcRenderer.on("host:message", ...)` 派发 `{data: payload, origin: location.origin}`。
  这样 `cinema.js` 的 `hostPost()` 与 `addEventListener` 都不用改一行源码。
  （备选注入手段是 [webFrame.executeJavaScript](https://www.electronjs.org/docs/latest/api/web-frame)，
  本版未使用。）

IPC 通道：`window:minimize` / `window:maximize` / `window:close`（`on`）、
`window:is-maximized` / `app:get-info`（`invoke`）、`host:post`（`on`）、
`window-state` / `host:message`（主进程 → 渲染进程）。
`maximize` / `unmaximize` 事件会同时转发 `window-state` 到 `electronAPI.onWindowState` 与
`chrome.webview` 的宿主消息。

### 4.2 无桥接时的优雅降级（确认结论）

**页面本身能优雅降级**。`cinema.js:137-146` 的 `hostPost()` 在没有
`window.chrome.webview` 时 `try/catch` 后返回 `false`；播放、SSE、搜索、点歌、控制室等
主链路只依赖 `?host=` 生成的 `isHost`，完全不受影响。受影响的仅是桌面附加功能：
`#tbLyrics`（`:1374-1384`，返回 false 时 toast「桌面歌词需要 Windows 桌面版支持」并回滚开关）、
置顶、`#btnOpenClassic`（`:1565`，toast「经典界面请用桌面版的「--classic」启动参数打开」）。
`windows-app/CINEMA.md:107` 声称浏览器下 `close`→`window.close()`、`max`→Fullscreen，
但**当前 `cinema.js` 未实现该分支**（只是 toast），此处如实记录，不按文档臆测。

本版提供了 `chrome.webview` 模拟桥接，所以上述附加功能在桌面版里可用；
桌面歌词这一项按规格不开独立浮窗（规格未要求 `renderer/lyrics.html`，已删除旧版实现），
主进程收 `lyrics` 消息后回 `lyrics-state` 让 `cinema.js:1357-1361` 的开关状态如实复位，
不会出现「按钮亮着但没有歌词窗」的不一致。

---

## 5. 配置要点

### 5.1 两份等价配置

> **⚠️ 配置优先级（2026-11-21 实测）**：electron-builder 实际加载的是 **`package.json` 的
> `"build"` 块**（构建日志：`loaded configuration file=package.json ("build" field)`）。
> 两份改动**必须同步**，只改 yml 不会生效——曾因此导致打包引用已删除的 lx-worker.js 而失败。

`package.json` 里有完整 `"build"` 块；`electron-builder.yml` 是逐项对应的中文注释版。
字段一致：`appId` `com.yiqi.listen.desktop`、
`productName` `一起听`、`copyright` `Copyright © 2026 一起听`、
`directories.output` `dist`、`files`、`extraResources`、
`win.target:["nsis"]` / `win.icon:"build/icon.ico"` / `win.artifactName:"一起听-Setup-${version}.${ext}"`、
完整 `nsis` 块、`compression:maximum`、`asar:true`。

`fileAssociations`：**无** —— 不注册任何文件扩展名关联（一起听不是文档类应用）。
`publish`：两份配置里都**不写**实体字段（避免误触发发布），仅作为可选注释放在
`electron-builder.yml` 末尾，见第 8 节。

### 5.2 `perMachine:false` 与 `true` 的区别及选择理由

| | `perMachine:false`（本版选用） | `perMachine:true` |
| --- | --- | --- |
| 安装范围 | 当前用户（每用户） | 所有用户（机器级） |
| UAC | **免 UAC**，普通用户双击即装 | 需要管理员提权，弹 UAC |
| 默认目录 | `%LOCALAPPDATA%\Programs\一起听` | `%ProgramFiles%\一起听` |
| 快捷方式 | 当前用户桌面 / 开始菜单 | 公共桌面 / 公共开始菜单 |
| 卸载注册表 | `HKCU` | `HKLM` |
| 数据目录 | `%APPDATA%\一起听\lan-data`（每用户隔离） | 同左（userData 仍按用户） |

**选择 `false` 的理由**：用户要「装上就用」，免 UAC 才能双击即装；桌面点歌房是个人使用软件，
不需要给机器上所有账户装；`YIQI_LAN_DATA_DIR` 放在 `%APPDATA%` 天然按用户隔离，
和每用户安装语义一致；`nsis.deleteAppDataOnUninstall:false`：收藏 / 喜欢的音乐在 userData 的
localStorage 中，卸载保留、重装即恢复。若以后要做机房/公用终端统一部署，
把 `perMachine` 改 `true` 即可，但记得同步把 `installer.nsh` 里的
`$LOCALAPPDATA\Programs\一起听` 换成 `$PROGRAMFILES\一起听`。

### 5.3 NSIS 简体中文向导与不乱码要点

- `language: "2052"`：简体中文 LCID（`0x0804`），指定安装器默认语言。
- `installerLanguages: ["zh_CN"]` + `multiLanguageInstaller: true`：把官方简体中文语言表
  编进多语言安装器，安装时可选语言、向导按钮/提示为中文。
- electron-builder 26 默认生成 **Unicode NSIS（NSIS 3.x）** 脚本，中文按 UTF-8 处理。
- `build/installer.nsh` 必须存成 **UTF-8 无 BOM**；文件里中文只出现在注释与路径，
  指令名、关键字、变量名一律 ASCII，避免任何编码歧义。
- `scripts/copy-node.ps1` 写成纯 ASCII（5.1 会把无 BOM UTF-8 当 ANSI）。
- 禁用 `Set-Content -Encoding UTF8`。

**覆盖安装的真正根因（2026-11-21，1.6.3 修复）**：前几版用
`taskkill /F /IM "一起听.exe"` 结束旧进程，但 **NSIS 安装进程是 GBK 代码页，中文进程名
传进 taskkill 会被编码破坏**，报「错误: 没有找到进程」而空转——旧版主程序 + 4 个 Electron
子进程 + 窗口探针全部存活，占住 exe 文件，于是出现「无法关闭」「不能打开要写入的文件」两种报错。
1.6.3 改用 `powershell.exe -EncodedCommand`（base64/UTF-16LE，脚本里无中文明文），
通过 WMI 按进程名精确匹配结束进程，不受代码页影响；base64 由 `build/gen_encoded_cmd.py`
生成，替换进程名后需重新生成。`preInit` 的 `SetOverwrite on` 作为兜底。

**覆盖安装（2026-11-21 起）**：`installer.nsh` 处理两类覆盖安装卡住的问题。

1. **「一起听 无法关闭」**：`!macro customInit` 在安装早期用
   `taskkill /F /T /IM "一起听.exe"` 强制结束旧版主程序及其子进程 `node.exe`。
   electron-builder 默认检测用温和方式关闭，会被本应用的退出确认（页面询问 + 5s 兜底
   原生框）卡住。
2. **「不能打开要写入的文件 …\Uninstall 一起听.exe」**：卸载器是独立进程，主程序进程
   不会占用它。`customInit` 同样 `taskkill /F /T /IM "Uninstall 一起听.exe"`；
   `!macro preInit`（在 `.onInit` 的 `SetOutPath` 之后、`installApplicationFiles` 之前）
   用 `SetOverwrite on` + `Delete "$INSTDIR\Uninstall 一起听.exe"` 强制覆盖旧卸载器。
   注意 `customInstall` 宏在文件写完之后才执行，来不及，必须用 `preInit`。

若仍被占用，通常是资源管理器开着安装目录（预览窗格锁文件）或杀毒软件实时防护，
关掉窗口 / 临时退出杀软后重试即可。卸载宏 `customUnInstall` 也先结束这两个进程。

### 5.4 卸载清理

`nsis.deleteAppDataOnUninstall: false`：**不删除** `%APPDATA%\一起听`（userData），
收藏歌单 / 喜欢的音乐在其中，卸载保留、重装即恢复。`build/installer.nsh` 只清缓存与旧版残留：

```nsis
RMDir /r "$LOCALAPPDATA\yiqi-listen-desktop-updater"
RMDir /r "$LOCALAPPDATA\一起听-updater"          ; 自动更新下载缓存
RMDir /r "$APPDATA\一起听\edge-cinema"           ; 旧 launcher 的 Edge 用户数据
Delete "$DESKTOP\一起听.lnk" / "$SMPROGRAMS\一起听\*.lnk"
RMDir /r "$APPDATA\yiqi-listen-desktop"          ; 旧版 2.5.0 残留
```

主进程侧 `before-quit` / `window-all-closed` 都会先 POST `/api/host/shutdown` 再 kill
`node.exe`，保证卸载/退出时 LAN 服务不残留、数据库正常关闭、端口释放。

---

## 6. 图标

`scripts/make-icon.mjs` 零 npm 依赖，读
`lan/public/cinema-assets/logo.svg`（120×120 viewBox：白色圆点
`<circle cx="40" cy="60" r="8.5"/>` + 三道 `M56 44a22 22 0 0 1 0 32` 等右凸弧，
`stroke-width="7" stroke-linecap="round"`；`design/cinema-ui-v5/assets/mark-on-dark.svg`
为同图形带 `translate(-11,0)` 的备选），按 SVG F.6.5 把弧端点参数换成圆心/起止角，
3×3 超采样光栅化成 **256×256 RGBA**（深色圆角径向渐变底 + 白色图形），
手写 PNG（自算 CRC32 + `zlib.deflateSync`），再 box-filter 降采样出 7 个尺寸，
拼成 **PNG-in-ICO**：`ICONDIR` 6 字节头（`reserved=0, type=1, count=7`）+ 7×16 字节目录项，
256 项的 `bWidth/bHeight` 按规范写 `0`、`wPlanes=1`、`wBitCount=32`、
`dwBytesInRes` 与 `dwImageOffset` 累加正确。

产物：`build/icon.png`（256×256）与 `build/icon.ico`（16/24/32/48/64/128/256，真实有效，非占位文件）。
`win.icon` 指向 `build/icon.ico`。实测输出：

```
[icon] SVG      : ...\lan\public\cinema-assets\logo.svg
[icon] circles  : 1, arcs: 3, stroke: 7
[icon] icon.png : 12022 bytes (256×256)
[icon] icon.ico : 27605 bytes, entries=7 [16,24,32,48,64,128,256]
[icon] ICO head : reserved=0 type=1 count=7
[icon] 256 entry: w=0 h=0 planes=1 bpp=32 bytes=12022 offset=15583
```

---

## 7. `dist/` 里哪些能发、哪些不能发

`npm run dist` 结束后 `dist/` 大致长这样：

| 路径 | 能否分发 | 说明 |
| --- | --- | --- |
| `dist\一起听-Setup-<version>.exe` | ✅ **唯一正式分发物** | 单个 NSIS 安装程序，发给用户双击即可 |
| `dist\win-unpacked\` | ❌ 不能发 | 未打包的绿色目录（含 `一起听.exe` 及全部 DLL / `resources/`），只是 electron-builder 的中间产物 |
| `dist\一起听-Setup-<version>.exe.blockmap` | ❌ 不能单独发 | 差分更新用的块哈希清单，供自动更新器比对（见第 8 节） |
| `dist\latest.yml` | ❌ 不能单独发 | 自动更新元数据（版本号、文件名、`sha512`、size、发布日期） |
| `dist\builder-effective-config.yaml` | ❌ 不能发 | electron-builder 把最终生效配置（含展开后的默认值）落盘，纯调试用 |
| `dist\builder-debug.yml` 等 | ❌ 不能发 | 调试日志 |

**结论：只把那一个 `*Setup*.exe` 交给用户。** 其余文件留在 `dist/` 里供 CI / 自动更新服务器用。
未配置 `publish` 时 `latest.yml` / `.blockmap` 仍会生成（NSIS 目标的默认行为），但它们不是给用户双击的东西。

---

## 8. 可选：自动更新与代码签名

### 自动更新（本版未启用，仅说明）

1. 加运行时依赖 `npm i electron-updater`，主进程 `autoUpdater.checkForUpdatesAndNotify()`。
2. `electron-builder.yml` / `package.json` 的 `build` 加：
   ```yaml
   publish:
     provider: github
     owner: YOUR_GITHUB_OWNER
     repo: YOUR_GITHUB_REPO
     # private: true / token: GH_TOKEN   # 私有仓库时
   ```
   并把 `latest.yml` + `*Setup*.exe` + `*.blockmap` 一起传到 GitHub Releases。
3. `latest.yml` 告诉客户端「最新版本是哪个文件、sha512 多少」；`*.blockmap` 让
   electron-updater 只下载变化的数据块做差分更新，减少下载量。
4. 自动更新**必须配合代码签名**，否则 Windows / electron-updater 会拒信。

### 代码签名（默认不启用）

**本仓库不包含任何签名证书或私钥**（`build/codesign/` 已被 `.gitignore` 排除）。
以前用过一张自签名的 `yiqi-codesign.pfx`，自签名证书 subject=issuer 都是 Yiqi Listen，
**不能消除 SmartScreen 的「未知发布者」拦截**——那需要被系统信任链签发的 OV/EV 证书，
所以打包流程默认不签名，builder 会打印 `signing is skipped`，安装包照常产出。

要自己启用签名，需自备一张 OV/EV 证书，放开 `electron-builder.yml` 里的
`cscLink` / `signingHashAlgorithms`（或设置 `CSC_LINK` 环境变量），打包时用环境变量提供密码，
打完立刻清掉，**不要把密码写进任何会提交的文件**：

```powershell
$env:CSC_LINK = 'C:\path\to\your-cert.pfx'
$env:CSC_KEY_PASSWORD = '你的PFX密码'
& 'C:\Program Files\nodejs\npm.cmd' run dist
Remove-Item Env:CSC_LINK, Env:CSC_KEY_PASSWORD
```

---

## 9. 逐条验收步骤

1. **源码核实**：`node -v` ≥ 22.5；`lan/server.mjs` 含 `node:sqlite` 导入且无 npm 依赖；
   `lan/public/cinema.html` 引用 `/cinema.js`、`/lyrics.js`、`/cinema.css`、`/cinema-assets/*`。
2. **依赖安装**：`npm install` 成功；`node_modules\electron\dist\electron.exe` 存在；
   `npx electron-builder --version` 输出 `26.18.1`。
3. **运行时**：`runtime\node.exe` 存在；`.\runtime\node.exe -v` 输出 `v22.23.1`；
   `runtime\LICENSE.npm` 存在（本机 Node 安装顶层无官方 LICENSE，脚本已如实打印并改存 npm 许可）。
4. **图标**：`build\icon.png` 为 256×256；`build\icon.ico` 头 6 字节 `00 00 01 00 07 00`，
   资源管理器能显示图形（白圆点 + 三道弧，深色圆角底）。
5. **打包**：`npm run dist` 成功，退出码 0；`dist\一起听-Setup-<version>.exe` 存在且体积合理
   （含 Electron ~100 MB + 自带 node.exe ~87 MB，压缩后约 90–120 MB）。
6. **干净机安装**：找一台**没有安装 Node.js** 的 Windows，双击 Setup.exe →
   出现简体中文向导 → 可改安装目录 → 完成；桌面与开始菜单出现「一起听」快捷方式；
   安装目录 `%LOCALAPPDATA%\Programs\一起听\resources\` 下有 `runtime\node.exe` 与 `lan\server.mjs`。
7. **启动**：双击快捷方式 → 自动拉起 LAN 服务（任务管理器可见随应用启动的 `node.exe`），
   窗口 1440×900、`autoHideMenuBar`、加载 `cinema.html?host=<64位hex>&desktop=1`；
   页面**没有**出现「请用桌面快捷方式 / 启动器启动」的 bootError；
   `%APPDATA%\一起听\lan-data\host-token.txt` 已生成。
8. **主功能**：搜索 / 点歌 / 播放 / SSE 实时同步 / 控制室可用；
   `GET http://127.0.0.1:<port>/api/state` 返回 200。
9. **桥接**：置顶开关生效且状态回显；「复制地址」写入剪贴板；「经典界面」打开
   `/index.html?...` 同源页面；托盘右键「显示主窗口 / 退出」可用；
   `maximize`/`unmaximize` 时页面 `window-state` 同步。
10. **单实例**：再双击一次快捷方式，不会起第二个服务/进程，只把已有窗口前置。
11. **退出清理**：关闭窗口或托盘退出 → 任务管理器里 LAN 服务的 `node.exe` 消失，
    端口释放（`netstat -ano | findstr :<port>` 无监听）；重新启动不会报端口占用。
12. **卸载清理**：卸载后安装目录与快捷方式消失；`%APPDATA%\一起听`（收藏 / 喜欢的音乐）
    **保留**，重装即恢复；只清理更新缓存与旧版残留。
13. **分发**：只把 `dist\一起听-Setup-<version>.exe` 发给用户；
    `win-unpacked\`、`*.blockmap`、`latest.yml`、`builder-effective-config.yaml` 一律不发。

---

## 10. 关键注意事项汇总

- **绝不 `git commit` / `git push`**；除读取外不修改 `electron-app/` 之外的任何文件。
- 后端 `server.mjs` 无端口回退，端口由主进程探测：先试固定 3000（二维码 / 防火墙规则稳定），
  被占用才回退 `listen(0)` 随机端口（此时需重新放行防火墙）。
- 关停顺序：先 `POST /api/host/shutdown`（带 `x-host-token`），等 400 ms（后端 80 ms 后
  `server.close` + `db.close()` + `process.exit(0)`），再 `kill` + `taskkill /T /F` 兜底。
- `YIQI_LAN_BIND=0.0.0.0`（2026-11-21 起）：桌面版同时监听所有网卡，手机同网扫码即可点歌。
  二维码地址取服务端检测到的网卡 IP（`lanUrls[0]`），主机操作仍靠 hostToken、管理接口靠
  `requireAdmin`，访客拿不到主机权限。防火墙用托盘「放行局域网防火墙」一键放行当前端口
  （只在专用/域网络），或手动运行 `build/allow-lan-firewall.ps1 <端口>`（需管理员）。
- `host-token.txt` 是主机凭证，放在 `%APPDATA%` 每用户目录；卸载默认保留用户数据，
  需彻底清理时手动删除该目录；不要提交到版本库。
- 后端会打印 `ExperimentalWarning: SQLite is an experimental feature`（Node 22 的正常行为），
  主进程已捕获 stdout/stderr 到 `serverLog`，仅在启动失败时把尾部 20 行放进错误弹窗。
- `electron-builder.yml` 与 `package.json` 的 `build` 块内容对应，但**实际以 package.json 为准**；
  改打包配置时两份都要改，只改 yml 不生效（2026-11-21 踩坑记录）。

---

## 11. 真构建记录与行号快照说明

本机已实际跑通全流程并产出安装包（非纸面配置）：

- `npm install` 首次因 Electron 二进制下载 `RequestError: read ECONNRESET` 失败，设置
  `$env:ELECTRON_MIRROR='https://registry.npmmirror.com/-/binary/electron/'` 与
  `$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://registry.npmmirror.com/-/binary/electron-builder-binaries/'`
  后重试成功（319 包，41s）；打包 `npx electron-builder --win --x64` 退出码 0，
  日志含 `building target=nsis file=dist\一起听-Setup-<version>.exe oneClick=false perMachine=false`、
  `no code signing certificate configured, signing is skipped`（未签名属预期）。
- 产物（V11 源码重构建，2026-11-15 15:22）：`dist\一起听-Setup-<version>.exe`
  **114,764,192 B**，SHA256
  `DF8BFB4679DAC3B2CB6CE0F184BBC6A03EB0927F5B75BBDD1EB4087AD5C12D03`；
  `dist\一起听-Setup-<version>.exe.blockmap` 120,840 B；`dist\builder-debug.yml` 6,667 B；
  `dist\win-unpacked\` 为 368 MiB 绿色中间目录。只发 Setup.exe 那一个文件。
- V11 重构建命令（PowerShell 5.1，需先设镜像两变量）：
  `$env:ELECTRON_MIRROR='https://registry.npmmirror.com/-/binary/electron/'`、
  `$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://registry.npmmirror.com/-/binary/electron-builder-binaries/'`、
  `& 'C:\Program Files\nodejs\npx.cmd' electron-builder --win --x64`（退出码 0，
  日志 `tmp_dbg/rebuild-v11.log`）。此次把 V11 的 `lan/public/cinema.html/css/js`
  与 `lan/server.mjs`（B站独立分区 / 去酷我 / QQ 封面 / 换一批 / 队列 / 歌词 / 重播）
  全部打进包，分发物与当前源码一致。
- 打包副本的 `resources/lan/server.mjs` 与打包当刻源码 SHA256 一致
  （`FECC3C7D4A30CC1F8EC7EEDA0471AFC9CFF17A2ACEFF51CC5E49D8609144F71A`）。
  本文件第 3 节引用的 `server.mjs` 行号是那一版快照：构建期间 V10 前端改动让
  `server.mjs` 由 242,398 B 增至 243,634 B，后续行号整体 +22（如 `/api/state`
  现 :3855、`/api/host/shutdown` 现 :4162、`--no-open` 现 :5025）；
  `node:sqlite`(:10)、`hostTokenFile`(:332)、`isHost`(:399) 未变。行号只用于定位，
  不影响配置正确性。
- 未做「无 Node 干净机双击安装 → 启动 → 托盘 → 卸载」的实机验收，第 9 节已给出
  13 条逐条步骤；正式分发前建议照跑一遍。
