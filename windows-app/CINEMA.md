# 一起听 · 影院版（W2 软件版 · V11 搜索分区 · 歌单广场精修 + 安装包）

> **⚠️ 本项目已冻结（2026-11-21）**：`windows-app/` 是历史 C# WinForms 实现，从未在本机编译验证，且网页→宿主消息解析已失效（`CinemaForm.cs` 用 `WebMessageAsJson` 解析 `cinema.js` 发出的字符串消息，导致所有控制指令被丢弃）。当前唯一活跃、唯一正式分发的桌面版是 **`electron-app/`（Setup 1.5.3）**，前端协议已固化在 `electron-app/src/preload.js`。本目录源码仅作为 Web↔宿主消息协议的历史参考保留，**不再修 bug、不再加功能**。以 `electron-app/package.json` 和 `electron-app/BUILD.md` 为唯一事实来源。


把 `design/walkman-home/w2-cinema.html` 那套影院首页做成了**真正能放歌的桌面软件**：系统边框窗口 + WebView2、托盘与桌面歌词、Edge `--app` 启动器，并额外提供 Electron + electron-builder NSIS 的 `*-Setup.exe` 安装分发形态。

V10 只做四件事：**右栏公告栏 / hero 整块删掉，改成「发现音乐」**（顶部「发现音乐 / 探索最新最热的音乐内容」+「歌单 / 排行榜」分段 tab + 可滚轮滚动的多列网格，全部社区歌单不再只截前 5 张；每卡方形封面、左上平台角标、右下导入箭头、歌单名、作者/曲目数/播放量、两行简介，照 CeruMusic 发现音乐排版）；**左栏封面 + 歌名 + 进度 + 三控制键用 space-between 铺满整列高度**（封面随视口宽高取 `min(100%,400px,calc(100vh - 360px))`，放大放小都不留大块空白）；**没放歌时的底部占位歌词改成 `is-single` 居中**（`top:50%;transform:translateY(-50%)`，不再被 26% 渐隐裁掉）；**搜索按网页端两列结果卡重排，B站独立分区**（`.result-row` 三列网格避免「点歌」按钮竖排错位；音乐平台合并为「全部平台」，哔哩哔哩单独一个分区按钮，不再混进全部结果；`/api/search` 的 `all` 只走音乐平台、`bili` 单走 B站）。

V8 的底子全部保留：首页是歌单广场（网易云 / QQ音乐 / 酷狗三平台用户自制歌单，带真实封面、作者、播放量、曲目数，点开可看整张歌单并一键导入队列；官方榜单收进「排行榜」分段）；窗口铺满自适应 + 动态背景（背景随当前歌曲封面做模糊渐变 + 星河粒子）；网页自绘标题栏已删、宿主改用系统标题栏（min/max/close 交给 Windows，视觉上只剩一条系统栏）。

配色仍是 **纯黑白两套**（夜黑 #0A0A0A / 纸白 #F2F1EE 反相，零彩色零渐变零发光零毛玻璃，1px 细线 + 留白）；功能按钮全部在窗口最右侧的外置功能条（「沉浸」唯一实心反相、固定最上）；底部是整首歌词的滚动轨道（照搬网页端丝滑滚动，当前句放大反白，上下渐隐）。

按截图批注清掉的干扰：标题栏「影院版」红标与房间名已删；沉浸层内「退出沉浸」按钮已删（按 Esc 或再点一次右侧实心「沉浸」退出）；左栏的进度条、上一首/播放/下一首三个控制键放回封面下方并水平居中；歌单卡点击有真实详情反馈。封面走 `normalizeCoverUrl` 统一协议相对 `//` / `http:` / 裸域名为 https，并把 `y.qq.com` / `qq.com` / `music.163.com` / `biliapi.com` 补进 `coverHostSuffixes`，修「有的歌单封面获取不到」。

V11 按后续四条截图批注继续精修：**B站搜索独立分区**（音乐平台合并为「全部平台」，哔哩哔哩单独入口，`/api/search` 的 `all` 不再并 B站）；**首页歌单广场去掉酷我**（只留网易云 / QQ音乐 / 酷狗三平台），QQ 音乐歌单详情封面也走 `normalizeCoverUrl` 归一化、空值回退列表封面；**「换一批」真的翻页**（服务端 `communityBatch` 递增 offset 传给三个 fetcher，前端换批后 `lastPlaylistKey=""` 强制重绘，不再每次返回同一组 24 张）；修三个交互 BUG：**队列删除响应直接带回整份 `state` 立即 `renderState`**（不再等 SSE 帧）、**跳歌瞬间 `lyricTrackReset()` + `renderPlaybackProgress()`**（上一首歌词不再残留到切歌）、**「上一首」按钮换成网页版同款重播描边图标**（`#btnPrev` 仍走 `POST /api/playback/replay`，图标改为圆弧箭头 + 描边）。

界面全部来自真实房间状态，不是静态 mockup：SSE 实时同步队列 / 播放 / 音源，搜索点歌直接进队列，播放主机持有 `<audio>`，歌词、封面、进度都是活数据。影院版界面不再显示在线成员列表、头像或房间聊天。

---

## 一、三种启动方式

### 1）源码态直接体验（推荐，免编译）

双击 `installer\影院版.cmd`。

它会：
1. 找 Node（优先 `runtime\node.exe`，其次 `YIQI_NODE_PATH`、系统安装的 Node、PATH 里的 `node`）；
2. 用 `node lan/server.mjs --no-open` 起本地服务，端口从 `lan/data/launcher-settings.json` 读，占用时自动往后试 10 个；
3. 读 `lan/data/host-token.txt`；
4. 用系统 Edge 以 `--app=http://127.0.0.1:PORT/cinema.html?host=TOKEN&desktop=1` 打开一个**没有地址栏、没有标签页**的独立窗口（1440×900，独立 user-data-dir，带 `--autoplay-policy=no-user-gesture-required`）；
5. 等这个窗口的所有 Edge 进程都退出后，自动 `POST /api/host/shutdown` 并回收服务进程。

关掉窗口 = 整套退出；不会留下后台服务。

### 2）原生 WinForms 窗口（完整软件形态）

```powershell
cd windows-app
dotnet run -c Release
```

或编译后直接跑 `windows-app\bin\Release\net10.0-windows\一起听.exe`。

- 默认进**影院版**（`CinemaForm`）；
- 想回旧的浅色经典界面：`一起听.exe --classic` 或 `dotnet run -- --classic`；
- 单实例 Mutex `Local\YiqiListenWindowsDesktop` 保持不变，避免两个播放主机同时抢歌。

`RoomServer.ConnectAsync()` 现在允许源码树里没有 `runtime\node.exe`（那是安装包才带的产物），会自动改用系统 Node。内容根目录可用 `YIQI_CONTENT_ROOT` 指定，只要求存在 `lan/server.mjs`。

### 3）浏览器里直接看

启好服务后访问 `http://127.0.0.1:3000/cinema.html?host=<host-token>`。没有 WebView2 时窗口按钮自动降级（最小化/关闭走浏览器能力，最大化走全屏），其余功能完全一致。

### 4）安装包（正式分发形态，装完即用）

工程在 `electron-app/`，产出 `electron-app/dist/一起听-Setup-1.0.0.exe`（V11 重构建，114,764,192 B / 109.45 MiB，SHA256 `DF8BFB4679DAC3B2CB6CE0F184BBC6A03EB0927F5B75BBDD1EB4087AD5C12D03`）。这是**单个 NSIS 安装程序**，发给用户双击即可：简体中文字向导、可改安装目录、每用户安装免 UAC、桌面/开始菜单快捷方式、控制面板可完整卸载、卸载不残留 `%APPDATA%\一起听` 与 `%LOCALAPPDATA%\Programs\一起听`。安装包自带 `resources/runtime/node.exe`（Node 22.23.1）与 `resources/lan/`（后端 8 个零依赖 .mjs + `public/` 全部静态资源），**用户机不用预装 Node / Python / npm**。

主进程 `src/main.js` 拉起本地 LAN 服务（专用空闲端口 + `--experimental-sqlite --no-open`），轮询 `GET /api/state` 到 200，读 `host-token.txt`，再用 `BrowserWindow` 加载 `cinema.html?host=<token>&desktop=1`；`src/preload.js` 用 `contextBridge` 模拟 `window.chrome.webview`，现有 `cinema.js` 一行不改即可复用置顶/复制地址/经典界面/控制室等宿主消息。单实例锁、托盘、退出时 `POST /api/host/shutdown` 再回收 `node.exe` 都齐备。

从零构建与验收细节见 `electron-app/BUILD.md`（394 行）：固定 `electron@35.7.5` + `electron-builder@26.18.1`，`nsis.language=2052` / `installerLanguages=["zh_CN"]` / `multiLanguageInstaller` 保证中文向导不乱码，`icon.ico` 是零依赖脚本生成的 7 尺寸真 256×256 ICO。`dist/` 里**只有那个 `*Setup*.exe` 是正式分发物**；`win-unpacked/`（368 MiB 绿色目录）、`*.blockmap`、`builder-debug.yml` 都是中间/调试产物，不发给用户。`publish` 与代码签名本版未启用，BUILD.md 第 8 节给了接入命令与 SmartScreen 说明。

---

## 二、界面与功能

| 区域 | 内容 |
| --- | --- |
| 系统标题栏 | 网页自绘标题栏已删，min / max / close 交给 Windows 系统边框；顶栏只剩品牌（新 LOGO + 一起听）+ 导航分组 pill，房间名只留在窗口标题 `document.title` |
| 右侧外置功能条 | 5 个按钮常驻可见，不藏菜单：**沉浸**（唯一实心反相，放最上）/ 功能 / 黑白 / 词 / 置顶 |
| 顶部 pill | 推荐（首页）、歌单广场、排行榜、队列、搜索 |
| 左栏 | 封面 + 歌名 / 歌手 + 进度条 + 上一首 / 播放暂停 / 下一首（三按钮水平居中）用 `space-between` **铺满整列高度**；封面宽度 `min(100%, 400px, calc(100vh - 360px))` 随视口缩放，放大放小都不留大块空白；不叠歌词、无 ♡、无说明文字；100 根波形节点保留但视觉隐藏以兼容进度巡检 |
| 右栏「发现音乐」 | **整块右栏全给歌单，没有 hero 公告栏**：顶部「发现音乐 / 探索最新最热的音乐内容」+「歌单 / 排行榜」分段 tab + `overflow-y:auto` 可滚轮滚动的多列网格（`repeat(auto-fill,minmax(176px,1fr))`）；当前批次 24 张三平台社区歌单都渲染（不再只截前 5 张），每卡方形真实封面 + 左上平台角标 + 右下圆形导入箭头 + 歌单名 + 作者/曲目数/播放量 + 两行简介（CeruMusic 发现音乐排版）；点卡开详情、点箭头一键导入队列；切「排行榜」显示官方榜单 |
| 底部滚动歌词 | 整首歌的词排成一条轨道，随进度 `translateY` 平滑上移（`.62s cubic-bezier(.25,.82,.3,1)`），当前句 **26px** 反白放大，已唱句降到 20% 不透明度，带上下渐隐；每行铺满整条宽度；**没放歌时占位句用 `.is-single` 居中**（`top:50%;transform:translateY(-50%)`），不再被 26% 渐隐裁掉；底栏背景三层点缀（中央暗光晕 / 左缘细同心环 / 顶部 1px 亮线） |
| 动态背景 | 背景随当前歌曲封面做 `blur(70px)` 模糊渐变 + 星河粒子（canvas 30fps 节流），上面再叠一层 `stage-veil` 暗纱保证前景可读 |
| 右侧「功能」菜单 | 设置、TV 沉浸、搜索、队列、排行榜、黑白互换、桌面歌词、置顶、复制地址、控制室、经典界面共 11 项 |
| 「沉浸」 | 同源 iframe 加载 `/tv`，星河 + 唱片 + 逐字歌词全部照搬 TV 大屏；影院页继续持有 `<audio>`，不跳页、不抢 host |
| 浮层 | 搜索（**网页端两列结果卡** `.result-row`、音乐平台下拉 + **B站独立分区按钮**、结果直接点歌）、歌单广场（三平台列表 + 换一批真翻页 + 一键导入）、排行榜（官方榜单）、队列（可删除）、设置 |
| 响应式 | `@media (max-width:1280/1024/820px)` + `(max-height:760/620px)` 共 5 档：列数、封面、卡片最小宽、搜索单列、顶栏 padding、隐藏次要文字同步收缩，1600×934 / 1366×768 / 1024×700 三档实测铺满不溢出 |
| 设置 | 房间名 / 音源 / 局域网地址、单曲循环、桌面歌词、置顶、纸白模式（反相）、复制访客地址、打开控制室、打开经典界面 |
| 控制室 | 点「管理员」先弹账号密码确认框，验证通过才以 iframe 打开 `/admin.html?embed=1`，**不跳页、不打断播放** |

托盘（原生窗口）：打开主窗、桌面歌词、锁定、开机启动、定时关闭（15/30/60/90 分）、复制地址、打开经典界面浏览器、退出。关闭按钮与经典版一致收进托盘而不是退出进程。

---

## 三、为什么它真能放歌

`cinema.js` 复刻了 `app.js` 的播放主机职责，没有走「再开一个 iframe 套旧页面」的取巧路线：

1. `POST /api/host/session {hostToken, clientId}` 换会话 token → 之后所有请求带 `authorization: Bearer` + `x-host-token`；
2. `POST /api/join`（如需）→ `POST /api/ping` 每 25 秒保活 → `GET /api/state` 首屏 → `EventSource("/api/events")` 收全量 `state`；
3. 换歌键是 `` `${itemKey(current)}:${playback.playbackId}` ``，**必须带 playbackId**，否则单曲循环 / 重播只换 id 会漏播；
4. 音频地址：优先 `item.audioUrl`；否则 `POST /api/music-url` 在 `["tx","wy","kw","kg","mg"]` 上逐个解析，两轮搜索 + `pickBestMusicMatch` 排除同名翻唱，试听片段自动换源（点名换 `sourceId` 最多 3 次）；
5. 播起来后每 1 秒 `POST /api/playback/status`（`startedAt` 毫秒、`position`/`duration` 秒）、应用 `seekSeed` 并回 `seekEcho`、跑 `advanceStallWatch` 卡死巡检；`ended` 上报 `/api/playback/ended`；直链中途失效会记 `resumeAt` 后重新解析并**接着原位置续播**；
6. 歌词用共享的 `/lyrics.js`（`YiqiLyrics.parse` + `activeLineIndex`），封面走 `/api/cover?url=` 代理，网易云用 `/api/cover/by-song` 兜底。

复用而不是复制：`lan/public/playback-utils.js` 的 `isThirtySecondPreview / parseDurationSeconds / pickBestMusicMatch / createStallWatch / advanceStallWatch` 直接 import。

---

## 四、网页 ↔ 宿主消息协议

网页 → 宿主（`window.chrome.webview.postMessage(JSON.stringify(...))`）：

```json
{"type":"window","action":"min|max|close|drag|topmost","value":true}
{"type":"lyrics","action":"toggle|show|hide","value":true}
{"type":"shell","action":"copy-address|open-classic|open-admin"}
```

宿主 → 网页（`core.PostWebMessageAsJson`）：

```json
{"type":"hello","desktop":true,"classic":false}
{"type":"window-state","maximized":false,"topmost":true}
{"type":"lyrics-state","visible":false}
```

控制室 iframe 关闭时向父页发 `{type:"yiqi-admin-close"}`（同源校验）。

浏览器里没有 `window.chrome.webview`，`hostPost()` 自动降级：关闭走 `window.close()`、最大化走 Fullscreen API、其余给一条提示 toast。

---

## 五、文件清单

| 文件 | 作用 |
| --- | --- |
| `lan/public/cinema.html` | 影院版页面骨架（动态背景层、右侧外置功能条、左栏封面+播放控制、右栏「发现音乐」分段 tab + 可滚多列歌单网格、底部滚动歌词轨道 `.is-single` 占位、搜索/队列/歌单详情/歌单广场/排行榜/设置六个浮层、B站独立搜索分区、功能菜单、管理员登录确认框、控制室 iframe、TV 沉浸 iframe）；版本 `?v=20261115-m9` |
| `lan/public/cinema.css` | 铺满自适应窗口 + 5 档响应式 + 两套纯黑白变量 + 右侧外置功能条 / 左栏 space-between 铺满 / 滚动歌词 / 发现音乐网格 / CeruMusic 式竖卡 / 网页端两列搜索结果卡 / 动态背景 / 浮层 / TV 沉浸样式 |
| `lan/public/cinema.js` | 真 host 客户端（会话、SSE、播放、搜索点歌（音乐平台合并 + B站独立分区）、滚动歌词轨道（换歌即重置）、社区歌单广场（去酷我 + 换一批翻页）+ 官方排行榜分段、队列删除立即重绘、动态背景星河、黑白切换、功能菜单、TV 沉浸、窗口消息）；`normalizeCoverUrl` 之外的协议相对封面在前端也兜一层 |
| `lan/public/cinema-assets/` | 纯黑白品牌矢量（「一个声源点 + 三道声波」标识）：`logo.svg`（白）/ `logo-paper.svg`（黑）/ `cover-default.svg`（深色）/ `cover-default-paper.svg`（浅色）/ `playlist-a..d.svg`（封面加载失败时回退） |
| `lan/server.mjs` | `GET /api/community/playlists` 与 `GET /api/community/playlist/<platform>/<id>` 抓三平台用户自制歌单（`COMMUNITY_ORDER=["wy","tx","kg"]`）；`GET /api/chart/playlists` 给「排行榜」分段；新增 `normalizeCoverUrl()` 统一 `//` / `http:` / 裸域名为 https，`coverHostSuffixes` 补 `y.qq.com` / `qq.com` / `music.163.com` / `biliapi.com`；`GET /api/search` 的 `all` 只走音乐平台、`bili` 单走 B站；`DELETE /api/queue/<id>` 响应带回 `state: publicState()`；`communityBatch` 换一批翻页；QQ 歌单详情封面归一化 |
| `windows-app/CinemaForm.cs` | 系统边框深色 WinForms + WebView2 + 托盘 + 桌面歌词（网页自绘标题栏已删，min/max/close 交给系统） |
| `windows-app/RoomServer.cs` | 新增 `CinemaUrl`；Node 路径解析放宽到系统 Node |
| `windows-app/Program.cs` | 默认 `CinemaForm`，`--classic` 回退 `MainForm` |
| `installer/cinema.ps1` | 系统 Node 起服务 + Edge `--app` 启动器（纯 ASCII，避免 PS 5.1 读 UTF-8 乱码） |
| `installer/影院版.cmd` | 双击入口 |
| `electron-app/package.json` / `electron-builder.yml` | 等价的 electron-builder 配置：`appId=com.yiqi.listen.desktop`、nsis 简体中文向导、perUser、桌面/开始菜单快捷方式、`extraResources` 打包后端 + 前端 + 自带 Node |
| `electron-app/src/main.js` / `src/preload.js` | 主进程（拉起 LAN 服务 / 单实例 / 托盘 / 优雅关停）与 `contextBridge` 模拟 WebView2 宿主桥 |
| `electron-app/build/icon.ico` / `installer.nsh` | 7 尺寸 256×256 真图标；自定义卸载宏清残留 |
| `electron-app/BUILD.md` | 从零构建命令、后端契约、产物清单、验收 13 步、自动更新/代码签名说明 |
| `electron-app/dist/一起听-Setup-1.0.0.exe` | **唯一正式分发物**（V11 源码重构建，114,764,192 B，SHA256 `DF8BFB4679DAC3B2CB6CE0F184BBC6A03EB0927F5B75BBDD1EB4087AD5C12D03`） |

静态页面与素材无需额外路由：`serveFile` 从 `publicDir` 提供且带 `cache-control: no-store`。服务端在 `lan/server.mjs` 加了两条只读社区歌单接口（`/api/community/playlists` 与 `/api/community/playlist/<platform>/<id>`），不动播放逻辑；歌单广场在平台抓取失败时优雅降级为品牌矢量封面占位，有缓存时可 `POST /api/queue/bulk` 一键导入。沉浸模式直接复用 `lan/public/tv.html` / `tv.css` / `tv.js`，没有复制 TV 逻辑，也没有新增 `<audio>`。

退出沉浸有三条路径，底层 `<audio>` 始终不断：再点一次右侧实心「沉浸」、父页 Esc、以及 TV iframe 内按 Esc（沉浸层内不再放退出按钮）。`lan/public/tv.js` 在检测到自己被嵌进 iframe 时捕获 Esc，用同源 `postMessage({type:"yiqi-immersive-esc"}, location.origin)` 转发给父页，`cinema.js` 的 `handleHostMessage` 收到后调 `closeImmersive()`；这样键盘焦点落在 TV 大屏里也不会卡在沉浸层。

---

## 六、验证（本机实测）

| 项目 | 结果 |
| --- | --- |
| `node --check`（`cinema.js` / `tv.js` / `server.mjs` / `cinema-test.mjs` / `check-v5.mjs`） | 5/5 通过 |
| `installer/cinema.ps1` PowerShell 语法解析 | 0 错误 |
| CDP 端到端 `tmp_dbg/cinema-test.mjs` | **94/94 通过，零脚本错误、零 console.error**（含 v10 发现音乐头 + 分段 tab、hero 已删、24 张三平台社区歌单全渲染、CeruMusic 式竖卡、滚轮真的能滚、左栏铺满整列、无歌占位 `is-single` 居中、搜索 B站独立分区 + 两列结果卡、排行榜分段切换、封面全有值、右侧外置功能条、动态背景四层、铺满窗口、黑白两套、TV 沉浸三条退出路径、真播 WAV；v11：去酷我、QQ 封面 https 归一化、`all` 不含 B站、换一批 batch 递增、重播描边图标、队列删除立即重绘、跳歌歌词立即清空） |
| 全量单测 `tmp_dbg/run-all-tests.mjs` | **89/89 通过**（`NODE_EXIT=0`，仅 SQLite ExperimentalWarning） |
| 静态截图 `tmp_dbg/v5-shots.mjs` | 5/5：`a-dark` / `b-light` / `buttons` / `brand` / `index-v5` |
| 交付自检 `tmp_dbg/check-v5.mjs` | `V5_CHECK=OK`，引用 23 条无断链、社交元素为 0、黑白变量无彩色残留、v10/v11 共 20 项（discoverGrid / lyricSingle / searchZone / responsive / communityOrder / replayIcon / queueDeleteState / lyricReset / batchRefresh 等）全 true |
| 三档视口 | 1600×934 / 1366×768 / 1024×700 均铺满且不溢出；另有 CSS 5 档响应式（宽 1280/1024/820、高 760/620） |
| 实际播放 | 真 180 秒 WAV，`currentTime` 2.6 秒里前进 2.61 秒；服务端 1Hz 收到 `status=playing, position>0` |
| 交互 | 发现音乐「歌单 / 排行榜」分段切换、24 张卡点开详情与一键导入、换一批、滚轮滚动、搜索（音乐平台合并 / 单 B站分区）两列结果卡点歌、黑白互换、右侧「功能」11 项菜单、TV 沉浸三条退出路径（再点「沉浸」/ 父页 Esc / iframe Esc 桥接）、SSE 换歌、窗口消息双向、管理员密码错不重建会话、iframe 控制室登录全程不离开 `cinema.html` |
| 界面约束 | 无自绘标题栏、无影院版红标、无房间名、无 hero 公告栏、沉浸层无退出按钮、`#setOnline` 已删、页面文本无「在线成员 / 房间聊天 / 人在线」、24 张歌单卡完整显示不被右侧裁切 |
| V10 细节（按截图批注） | 右栏整块给歌单（发现音乐网格 + 可滚轮 + 全部 24 张）；`normalizeCoverUrl` + `coverHostSuffixes` 补 QQ/网易/B站 CDN 修破图；左栏 space-between 铺满；无歌占位居中；搜索按网页端两列结果卡重排 + B站；5 档响应式放大放小不变形 |
| V11 细节（按截图批注） | B站独立分区（`all` 不并 B站）；首页去酷我只留 wy/tx/kg；QQ 歌单列表与详情封面归一化；「换一批」`communityBatch` offset 真翻页；队列删除带回 `state` 立即重绘；跳歌 `lyricTrackReset()` 清旧词；「上一首」改网页版重播描边图标；CDP 94/94 |
| 截图 | `design/cinema-ui-v3/shots/cinema-software.png`（软件实测）、`design/cinema-ui-v5/shots/{a-dark,b-light,buttons,brand,index-v5}.png` |

`dotnet build` 在本机被环境挡住：`dotnet --info` 显示只有运行时、**没有 .NET SDK**（`No .NET SDKs were found`，`C:\Program Files\dotnet\sdk` 不存在，全盘无 `MSBuild.dll` / `csc.dll`）。C# 部分已完成静态核对：`CinemaForm.cs` / `RoomServer.cs` / `Program.cs` 括号配对、依赖签名（`CinemaUrl`、`LyricsForm(Uri, DesktopSettings)`、`DesktopSettings.Load/Save`、`Get/Set/CancelScheduledShutdownAsync`）与现有 `MainForm.cs` 风格一致；装好 SDK 后执行 `dotnet build windows-app/YiqiMusic.Windows.csproj -c Release` 即可编译。

> 注：`tmp_dbg/run-all-tests.mjs` 用单进程 `import` 所有 `lan/tests/*.test.mjs`，因为当前沙箱里 `node --test` 派生子进程会失败；它不是产品代码，只是本机验证工具。

## 七、与旧版共存

影院版与经典版是同一个服务、同一个 `lan/data`、同一套房间状态，随时可以切。旧 `MainForm` 一行没删；不喜欢新界面就 `--classic`。两个版本不要同时开（单实例 Mutex 会拦）。
