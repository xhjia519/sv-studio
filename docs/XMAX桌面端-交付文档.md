# XMAX 桌面端（Windows）交付文档

> 更新日期：2026-11-21　版本：v1.13.0　平台：Windows 10/11 x64
> 一句话说明：**XMAX 是一个 Electron 个人工具箱，把短视频下载、文件加速下载、Minecraft 启动器、数学工具、编码转换、倒数日历、局域网手机下载等 14 个功能收在一个无边框窗口里，带托盘常驻。**
> v1.10.0 重点：**重写下载内核**（网络并发取、磁盘单队列顺序落盘），解决「加线程没用、越加越慢、下载时卡顿」的问题，USB 慢盘实测提速约 2 倍。
> v1.11.0 重点：**剪贴板自动识别**——软件挂在后台时自动读取剪贴板，发现受支持的分享链接就从托盘弹回前台，弹出一条确认卡，用户点「解析并下载」或「仅填入」。
> v1.12.0 重点：**加速下载（第 14 个工具）**——粘贴任意文件的 http(s) 直链，就能用 v1.10 的多连接分片内核加速下载，不再依赖解析服务；文件名智能推导、Referer 自动注入、断点续传、多行排队。

---

## 一、交付物

| 交付物 | 路径 | 说明 |
| --- | --- | --- |
| 便携版程序 | `D:\tools\sv-studio\dist\XMAX-1.13.0-portable.exe` | 约 138 MB，免安装，双击即用，首次启动会自解压 |
| 源码工程 | `D:\tools\sv-studio` | Electron + 原生 HTML/CSS/JS |
| 开发启动脚本 | `D:\tools\sv-studio\启动 XMAX.bat` | 直接调用 `node_modules\electron\dist\electron.exe` |
| 配套解析服务 | `D:\projects\short_videos\api\sv.php` | 电脑端 PHP 解析接口，默认被 App 调用 |
| 配套安卓版 | `D:\projects\short_videos\XMAX视频下载-v1.3.apk` | 已内置解析，手机可不连电脑（详见其单独文档） |

历史版本（可删）：`dist` 下另有 `XMAX-1.6.0 / 1.7.0 / 1.8.0 / 1.9.0 / 1.10.0 / 1.11.0 / 1.12.0 / 1.12.1 / 1.12.2-portable.exe` 与 `win-unpacked` 未打包目录。

---

## 二、运行环境

| 项 | 要求 |
| --- | --- |
| 操作系统 | Windows 10 / 11 x64（Win11 下启用系统亚克力磨砂，旧系统自动降级为 CSS 效果） |
| 运行依赖 | 无需单独安装 Node/Electron，便携版已内置 |
| 网络 | 解析下载、B站收藏、局域网手机下载需要联网 |
| 可选依赖 | PHP 8.3（`D:\server\php83\php.exe`）、nginx（`D:\server\nginx`）、看护脚本（`D:\server\watchdog.ps1`）——仅「服务看护」与「解析下载」的后端用到；缺失时其他模块照常可用 |

启动方式：

1. 双击 `XMAX-1.11.0-portable.exe`。
2. 首次启动弹出 SmartScreen「未知发布者」时点「更多信息 → 仍要运行」（未做代码签名）。
3. 关闭窗口默认收进系统托盘，不会退出；退出走托盘右键菜单「退出 XMAX」。

---

## 三、功能总览（14 个页面）

| 分区 | 页面 | 功能 |
| --- | --- | --- |
| — | 工具首页 | 按「媒体工具 / 游戏 / 学习与效率 / 共享与系统」四区收纳全部工具卡片 |
| 媒体工具 | 解析下载 | 粘贴抖音 / 快手 / 小红书 / B站 / 视频号 等分享链接，解析无水印直链并下载 |
| 媒体工具 | 加速下载 | 粘贴任意文件直链（安装包 / 压缩包 / 大文件），多线程分片加速下载，断点续传 + 多行排队（v1.12 新增） |
| 媒体工具 | 批量任务 | 读取 TXT 链接列表逐条解析下载，已存在文件自动跳过 |
| 媒体工具 | 任务管理 | 汇总历史任务结果，失败项一键重新解析 |
| 媒体工具 | B站收藏夹 | 用 SESSDATA 抓取收藏夹全部视频短链，导出 TXT 送入批量下载 |
| 游戏 | Minecraft | 内置官方原版 PCL（Plain Craft Launcher 2），未做修改 |
| 游戏 | Axolotl | 内置 Axolotl 便携版，基于 Modrinth 的实例式启动器 |
| 学习与效率 | GeoGebra | 离线 GeoGebra 图形计算器，可调坐标轴/网格/工具栏/代数输入 |
| 学习与效率 | 中文电码 | 汉字与四位标准电码双向转换，内置数据表离线可用 |
| 学习与效率 | 倒数日历 | 倒数 + 正数双模式（v1.9 新增），桌面通知提醒 |
| 共享与系统 | 手机下载 | 局域网 HTTP 服务，手机浏览器直接解析下载 |
| 共享与系统 | 服务看护 | nginx + PHP 六端口池状态、一键启停、watchdog 看护、日志查看 |
| 共享与系统 | 偏好设置 | 壁纸、磨砂模糊度、托盘行为，改完自动保存 |

---

## 四、关键模块说明

### 1. 解析下载

- 平台识别（`lib/downloader.js`）：抖音、快手、小红书、B站、微博、**视频号**。
- 解析走后端接口，默认 `http://127.0.0.1:8080/api/sv.php`（在「服务看护」里启动 PHP 池 + nginx 后可用）。
- 下载按平台自动注入 `Referer`（抖音 `https://www.douyin.com/`、B站 `https://www.bilibili.com/` 等），规避 CDN 防盗链。
- **并发默认「自动」**（`config.download.connections = -1`）：先探测保存盘的真实写入速度，再决定开几条连接，详见下文「下载性能」。
- 支持视频、图集、实况照片三类媒体；保存到「下载 / XMAX」目录（可在偏好设置里改）。
- `Ctrl + Shift + V` 一键读取剪贴板。
- 开始新下载时，上一个任务自动转入后台继续下载，完成 / 失败都会弹提示；界面进度条始终跟随最新任务，多任务互不覆盖。
- **视频号解析（v1.13 新增）**：`weixin.qq.com/sph/…` 公开分享链接与官方预览链接走独立线路——社区免费接口 `api.bugpk.com`（主线路 `wxsph` + 聚合线路 `short_videos` 兑底），返回带时效签名的腾讯 CDN 直链；实测无需特殊 Referer、HTTP 206 支持 Range，直接复用加速内核。批量任务 / 手机下载页 / 剔贴板识别同步支持（共用 `parseShare`）。接口为第三方服务，可用性不受本软件控制。

#### 下载内核（v1.10 重写）：为什么以前「加线程没用」

旧实现是「N 个线程各自随机定位写同一个文件」：先 `ftruncate` 把文件撑到完整大小，再把文件切成 `clamp(size/(connections*8), 1MB, 8MB)` 的分片，每个分片用 `fs.createWriteStream(part, {flags:'r+', start:seg.start})` **直接跳到文件中间写**。

这在固态盘上没问题，但保存到 U 盘 / 移动硬盘（exFAT、分配单元大）时是灾难：多个写指针在盘片上互相跳来跳去，闪存控制器只能反复擦写，吞吐暴跌。实测用户的 `G:`（USB exFAT）盘：

| 实现 | 1 线程 | 4 线程 | 8 线程 |
| --- | --- | --- | --- |
| 旧实现 | 0.45 MB/s（44.4s） | 0.44 MB/s（45.6s） | 0.47 MB/s（42.6s） |
| 新实现 | 0.81 MB/s（24.8s） | 0.68 MB/s（29.3s） | 0.83 MB/s（24.0s） |

（20 MB 文件，本地模拟 CDN 每连接限速 2 MB/s，目录 `G:\Downloads`）

结论很直白：**旧实现线程数从 1 加到 8，耗时纹丝不动**——正是用户说的「加了线程也没用」。新实现同样条件下快约 2 倍，而且线程数不再是用户要操心的旋钮。

新内核的分工（`lib/accelerator.js` + `lib/disk.js` + `lib/net.js`）：

1. **网络侧并发**：多个 worker 各自用 `Range` 请求不同分片，整段落进内存 Buffer（失败不污染磁盘），带 20 秒停滞超时与 3 次重试。
2. **磁盘侧单队列**：所有分片完成后交给**唯一**的写队列，按 `completed` 严格递增的偏移顺序 `fh.write()` 落盘 —— 全程**零随机定位写、零重叠**。分片之间用序号缓冲，谁先到都得排队等前一个落盘。
3. **按盘速决定并发**：`disk.probe()` 顺序写 2 MB 并 `fsync` 测真实落盘速度，再 `planConcurrency()` 降级——盘速 < 4 MB/s 直接单流（这也是顺序写在物理上最优的形态），< 8 MB/s 给 2 连接，< 16 MB/s 给 4，固态盘才放 8。用户把线程数手动拉满也会被按盘速压回来。
4. **连接复用**：`lib/net.js` 用 keep-alive Agent（`maxSockets 64`），不再每个分片重建 TCP/TLS；统一 `Accept-Encoding: identity` 避免二次压缩。
5. **续传**：`.part` 文件本身就是「已完成的连续前缀」，配 `.part.json`（只存 `{version, size, etag, completed}`），中断后从实际文件长度接着写，不用重新对齐分片。
6. **不再卡界面**：元数据改成异步写并 1.5 秒合并一次（旧版每次分片完成同步 `writeFileSync` 阻塞主进程）；进度事件 IPC 合并到 120 ms 一帧，渲染层用 `requestAnimationFrame` 合并并用 `transform: scaleX()` 画进度条（避免 `width` 触发整页排版）。
7. **磁盘错误说人话**：ENOSPC/EBUSY/EIO/-4094 等翻译成「G: 磁盘可能已断开或数据线松动（建议改到本机固态盘）」，不再只抛 `unknown error, write`。

> 如果下载明显慢，先看完成提示里的「保存盘写入只有 X MB/s」——大概率是保存目录落在 U 盘 / 移动硬盘 / 网络盘上。把保存目录改到本机固态盘（偏好设置 → 下载目录）是最有效的单项优化，比加线程有用得多。

**升级时的配置迁移**：v1.9 及更早的 `config.json` 里 `connections` 是写死的 `4`，v1.10 首次启动会自动改成 `-1`（自动）并写入 `schemaVersion: 2`；如果用户手动选过 `0`/`8`/`16` 则保持原值不动。其他配置（保存目录、主题、局域网）不受影响。

### 2. 剪贴板自动识别（v1.11 新增）

> 需求原话：「软件挂在后台时，剪贴板要自动读取，自动从托盘弹出然后用户确认下载」。

工作方式（`lib/clipboardWatch.js` + `main.js` 的 `revealForClipboard()`）：

1. **每 900 ms 读一次剪贴板**（`clipboard.readText()`），只在文本变化时才做后续判断，几乎不吃 CPU。
2. **只认受支持的分享链接**：用秒级时间戳正则从整段分享文案里抠出 http(s) 链接，再按域名判断平台（抖音 / 快手 / 小红书 / B站 / 微博 / 头条 / 皮皮虾 / 最右）。纯文本、普通网址不会打扰。
3. **区分前台与后台**：
   - 窗口在后台（不可见、最小化、未聚焦）→ **立刻弹回前台**。
   - 窗口在前台 → 只记下这条链接，**不打断用户**；等他切走（收进托盘或最小化）后再提醒。
4. **弹出动作**：显示窗口并切到「解析下载」页 + 设置 2.6 秒的临时置顶（`setAlwaysOnTop(true,'floating')`）+ 任务栏闪烁 + 托盘气泡。
5. **界面确认卡**：窗口顶部滑下一条磨砂玻璃卡，显示平台徽章、识别到的链接原文，三个动作——
   - **解析并下载**：填入输入框并立刻解析；
   - **仅填入**：只把文案写进输入框，等用户自己点解析；
   - **×**：忽略，20 秒后也会自动收起。
6. **去重**：同一条链接只提醒一次（最近 50 条记在内存里）；已经提醒过又被重新复制的，忽略。
7. **刷新窗口不丢**：命中的链接暂存在主进程 `clipPending`，页面 `did-finish-load` 后会补发一次。

开关在「偏好设置 → 系统 → 剪贴板监听」，默认开启，配置项是 `config.clipboardWatch`。托盘右键菜单也有一条「从剪贴板解析」，手动触发时如果剪贴板里没有可识别的链接会给出提示。

涉及文件：`lib/clipboardWatch.js`（新增）、`main.js`（`windowInBackground` / `revealForClipboard` / `startClipboardWatch` + 4 个 `clipboard:*` IPC）、`preload.js`（6 个方法）、`renderer/app.js`（`showClipBar` / `hideClipBar` / `clipBarFill` / `clipBarGo` / `initClipboardBridge`）、`renderer/index.html`（`#clip-bar` 浮层 + `#clip-watch` 开关）、`renderer/styles.css`（`.clip-bar` 系列样式）。

### 3. 加速下载（v1.12 新增）

> 需求原话：「加一个加速下载文件的功能」。

**定位**：把 v1.10 重写的下载内核开放给任意 http(s) 文件直链——安装包、压缩包、音视频、数据集等大文件不用走解析服务，直接吃多线程分片并发、磁盘感知限流、keep-alive 连接复用与断点续传。分享链接（抖音/B站等）仍走「解析下载」，两者互补。

工作方式（`lib/filedl.js` + `main.js` 的 4 个 `filedl:*` IPC）：

1. **多行队列 + 并行**：输入框每行一条直链（行内混着标题文案也能抽出链接）；快盘（≥15 MB/s）最多 3 条任务并行下载、每条内部再按盘速开多连接，慢盘自动逐条避免随机写退化。`Ctrl + Shift + V` 也能读剪切板。
2. **文件名智能推导**：显式指定（仅单条时生效）> `Content-Disposition`（含 RFC 5987 中文）> URL 路径名 > `file-时间戳`；URL 名缺后缀时发一次 `Range: 0-0` 头探测，用 `Content-Type` 补常见扩展名（zip / exe / pdf / mp4 等 30 余种，绝不补 .html——那多半是错误页）。
3. **Referer 自动注入**：默认取链接 origin（`https://host/`），防盗链 CDN 不再 403；高级选项可手动指定。
4. **已存在跳过 / 覆盖**：目标文件已存在默认跳过；勾选「覆盖已存在」重下。存在 `.part` 断点则自动续传（复用 v1.10 的 `.part` + `.part.json` 机制）。
5. **取消与续传**：单条「取消」或「全部取消」都保留断点，重新添加同一链接即可从断点继续。
6. **进度呈现**：每条任务独立进度条（**按实际写入磁盘的字节统计**，不会提前到 100%）+ 实时速度 / 剩余时间 / 线程数徽章，完成后可一键打开文件位置；窗口刷新后通过 `filedl:snapshot` 恢复列表。
7. **慢盘自适应**：与解析下载同一套 `disk.probe()` 逻辑，`config.download.connections` 全局生效——保存盘 < 4 MB/s 自动单线程顺序写，< 8 给 2 连接，< 16 给 4，固态盘 8 连接。
8. **单流兜底**：源站不支持 Range、文件 < 2 MB 或探测失败时，自动回退 `downloader.downloadAsset` 单流下载（本次已给它补上 `referer` 参数并导出）。

涉及文件：`lib/filedl.js`（新增）、`lib/downloader.js`（`downloadAsset` 导出 + `referer` 参数）、`main.js`（`filedl:start / cancel / cancel-all / snapshot`）、`preload.js`（6 个方法）、`renderer/index.html`（`data-page="filedl"` 页面 + 导航与首页卡片 + `bolt.svg` 图标）、`renderer/app.js`（`fdlHandleEvent / fdlPaint / startFileDl / pasteIntoFdl / clearFdl / restoreFdl`）、`renderer/styles.css`（`.fdl-*` 系列 + badge 状态色 ok/warn/err/live）。

保存目录独立配置：`config.fileOutDir`（默认与解析下载相同的「下载 / XMAX」），在加速下载页内更改。

### 4. 批量任务 / 任务管理

- 批量：选择 TXT（每行一条短链），可设间隔 `delay`、条数上限 `max`、是否覆盖 `force`、文件名是否带标题 `withTitle`。
- 断点续传：目标文件已存在则跳过，中断后重跑即可继续。
- **v1.10 起批量下载改为进程内原生实现**（`lib/batch.js`），不再 fork PowerShell 调 `curl.exe`：
  - 旧路径每条链接只有一个 `curl` 连接、串行执行，加速器完全不参与，这是「批量特别慢」的根因。
  - 现在每条走完整的下载内核（多分片 + 顺序落盘 + 连接复用）；探测到快盘（≥15 MB/s）时多个条目并行处理（最多 3 条），慢盘则逐条以避免互相拖累。
  - 取消、进度、失败清单都在进程内，不再有 `taskkill` 和子进程残留。
  - 保留 `resources/scripts/sv_download.ps1` 作为独立脚本，但桌面端已不再调用。
- 任务记录写入 `%APPDATA%\XMAX\tasks.json`，任务页可对失败项重新解析。

### 5. B站收藏夹

- 需在偏好里填 B站 `SESSDATA`（浏览器 Cookie 中复制）。
- 抓取收藏夹全部视频，生成 `b23.tv` 短链 TXT，可直接导入批量任务。

### 6. 游戏启动器

- PCL 与 Axolotl 均为打包时通过 `extraResources` 释放到程序目录（`resources/pcl`、`resources/axolotl`），不打包进 asar。
- PCL 为官方未修改版本（正式版 2.13.1.1），PCL 自身的下载策略与赞助体系保持原样。
- 两个启动器互相独立，可并行使用。

### 7. GeoGebra / 中文电码

- 均为离线资源：GeoGebra 在 `assets/geogebra`，中文电码数据表内置于 `renderer/modules/telegraph.js`。
- GeoGebra 配置（appName、坐标轴、网格、菜单栏、工具栏、代数输入）保存在 `config.geogebra`。

### 8. 倒数日历（v1.9 重点）

- 两种模式：`down` 倒数（距离目标还有多久）、`up` 正数（从某天起已经过了多少天/时/分）。
- 数据存在渲染进程 localStorage，键名 `xmax.countdown.events.v1`。
- 到点通过 Web Notification 提醒；正数事件不会被「清理已结束」误删。
- 侧边栏已修复超出高度无法滚动的问题（`.nav` 加 flex + overflow-y，配细滚动条样式）。

### 9. 手机下载（局域网）

- 内置 HTTP 服务（`lib/lanServer.js`），默认端口 `8765`，监听 `0.0.0.0`。
- 手机与电脑连同一 Wi-Fi，浏览器打开页面即可解析、预览、下载（视频/图集/实况）。
- 接口：`/api/ping`、`/api/parse?url=...`、`/api/media?url=...&kind=...`（支持 Range 拖动播放）。
- 端口可在偏好里修改；占用会提示换端口。

### 10. 服务看护

- 拉起 PHP 内置服务器池：端口 `9001–9006`，根目录 `D:\projects\short_videos`，日志 `D:\server\logs\php-studio.log`。
- 拉起 nginx：`D:\server\nginx`，配置 `conf/shortvideos.conf`，统一入口 8080。
- watchdog：`D:\server\watchdog.ps1`，进程异常时自动拉起。
- 日志页可看 watchdog / nginx error / nginx access / php 四类日志尾部。

### 11. 偏好设置

- 壁纸：10 张内置图（apple-bigsur/monterey/sequoia/sonoma/ventura、huawei-lake/lily/mist/purple/snow）或系统壁纸、自定义图片。
- 磨砂模糊度可调（`theme.blur`）。
- 托盘行为：关闭窗口是否收进托盘（`closeToTray`）。

---

## 五、数据与配置位置

| 内容 | 路径 |
| --- | --- |
| 打包版配置 | `%APPDATA%\XMAX\config.json` |
| 开发版配置 | `%APPDATA%\xmax\config.json` |
| 任务历史 | `%APPDATA%\XMAX\tasks.json` |
| 倒数日历事件 | localStorage（Chromium 用户数据目录内，键 `xmax.countdown.events.v1`） |
| 默认下载目录 | 系统「下载 / XMAX」（可改 `outDir` / `batchOutDir` / `favOutDir` / `fileOutDir`） |
| 加速下载目录 | `config.fileOutDir`：加速下载页的保存目录，默认与解析下载相同；并发复用 `config.download.connections` |
| 剪贴板监听 | `config.clipboardWatch`：`true` 默认开启，`false` 关闭自动识别 |
| 下载并发配置 | `config.download.connections`：`-1` 自动（默认，按保存盘实测速度定）、`0` 强制单流、`>0` 指定线程数（仍会被盘速压回） |
| 未完成下载 | 目标文件旁的 `<文件名>.part` + `<文件名>.part.json`，保留即为续传依据 |
| 开发版下载脚本 | `D:\tools\sv_download.ps1`；打包版为 `resources\scripts\sv_download.ps1`（v1.10 起桌面端不再调用，仅作独立脚本保留） |

---

## 六、开发与打包

### 技术栈

| 项 | 版本/说明 |
| --- | --- |
| Electron | 33.4.11 |
| electron-builder | 25.1.8 |
| 前端 | 原生 HTML/CSS/JS，无框架；`renderer/app.js`（约 50 KB）+ 三个模块（countdown / geogebra / telegraph） |
| 主进程 | `main.js`（窗口、托盘、IPC、配置）、`preload.js`（contextBridge 白名单） |
| 模块库 | `lib/downloader.js`、`lib/runner.js`、`lib/taskStore.js`、`lib/service.js`、`lib/lanServer.js`、`lib/biliFav.js`、`lib/accelerator.js`、`lib/net.js`、`lib/disk.js`、`lib/batch.js`、`lib/filedl.js`、`lib/clipboardWatch.js` |

### 开发运行

```powershell
cd D:\tools\sv-studio
npm install          # 首次
npm start            # 等同 electron .
# 或双击「启动 XMAX.bat」
```

> 注意：开发启动前先彻底退出已运行的 XMAX（含托盘里的），否则单实例锁会让新进程直接退出。
> 需要调试 UI 时可加 `--remote-debugging-port=9222` 后用 CDP 连接。

### 打包

```powershell
cd D:\tools\sv-studio
npm run dist         # electron-builder --win portable
```

- 产物：`dist\XMAX-<version>-portable.exe`
- 打包配置在 `package.json` 的 `build` 段：
  - `files`：`main.js`、`preload.js`、`renderer/**`、`lib/**`、`assets/**`（排除 `assets/pcl`、`assets/axolotl`）
  - `extraResources`：`resources/scripts → scripts`、`assets/pcl → pcl`、`assets/axolotl → axolotl`
  - `asar: true`，`portable.artifactName = XMAX-${version}-portable.exe`
- 改版本号：`package.json` 的 `version` 字段，同时界面侧栏底部版本号（`renderer/index.html` 的 `v1.12 · xmax`）建议一并更新。
- 打包前记得本地没有残留 XMAX/electron 进程（单实例锁会拦住新实例，但测试时容易误连旧进程）。

---

## 七、版本历史

| 版本 | 变更 |
| --- | --- |
| v1.6.0 | 基础工具箱结构，媒体工具 + 游戏 + 服务模块 |
| v1.7.0 | 集成 PCL 与 Axolotl，移除 PCL 下载限制 |
| v1.8.0 | 集成 GeoGebra、中文电码、倒数日历，整理四区分区 |
| v1.9.0 | 倒数日历新增正数模式；修复侧边栏无法滚动；托盘与文案调整 |
| v1.10.0 | **下载内核重写**：网络并发取 + 磁盘单队列顺序落盘，线程数与盘速自动匹配；keep-alive 连接复用；断点续传重做；进度事件节流与 rAF 合并，消除下载时界面卡顿；批量下载从 PowerShell+curl 改为进程内原生实现；磁盘写入错误中文化 |
| v1.11.0 | **剪贴板自动识别**：后台驻留时轮询剪贴板，识别到受支持平台链接就弹回前台并给一条磨砂确认卡（解析并下载 / 仅填入 / 忽略）；同一链接只提醒一次，前台时不打扰；托盘菜单加「从剪贴板解析」；偏好设置加监听开关 |
| v1.12.0 | **加速下载（第 14 个工具）**：任意 http(s) 文件直链直接复用 v1.10 多连接分片内核；文件名智能推导（Content-Disposition / Content-Type 补后缀）；Referer 自动注入；已存在跳过 / 覆盖；断点续传与取消；多行链接逐条排队；不支持 Range 时单流兑底；保存目录独立配置 `fileOutDir` |
| v1.12.1 | PCL2 换回官方原版发布版本（2.13.1.1，未修改），按《PCL 分发有限许可》轻度使用条款分发；清理修改版遗留 DLL；仓库新增 LICENSE（MIT）与 THIRD-PARTY-NOTICES，README/文档补齐开源声明 |
| v1.12.2 | 修复下载任务三问题：① 进度改按**实际写入磁盘的字节**统计（旧公式把内存中未落盘的取回字节计入，多线程时进度条提前到 100% 而磁盘仍在写最后一段，看起来卡死在最后）② 解析下载支持**后台多任务**：开始新下载时上一个自动转入后台继续，完成 / 失败都弹提示，界面不再互相覆盖 ③ 加速下载支持**多任务并行**（快盘最多 3 条并行、慢盘自动逐条），开启下一个不再影响上一个 |
| v1.13.0 | **微信视频号解析**：解析下载 / 批量任务 / 手机下载 / 剔贴板识别全面支持视频号公开分享链接（`weixin.qq.com/sph/…`），走第三方免费接口 api.bugpk.com（wxsph 主线路 + short_videos 兑底），直链为带时效签名的腾讯 CDN（支持 Range），复用多线程加速内核 |

---

## 八、验证情况

已实测（打包态 + CDP 自动化）：

- 倒数日历正数卡片：徽标「正数中」，显示「已经过 10 天 03:26:38」，倒计时卡片不受影响。
- 侧边栏滚动：720px 与 560px 窗口高度下都能滚到最底部（偏好设置）。
- 单实例锁、关闭收托盘、托盘菜单跳转页面正常。
- 打包产物 `XMAX-1.11.0-portable.exe` 可独立启动。

v1.10.0 下载内核专项验证：

| 项目 | 结果 |
| --- | --- |
| 慢盘（`G:` USB exFAT）新旧对比 | 20 MB 文件：旧 42.6–45.6 s（0.44–0.47 MB/s，与线程数无关），新 24.0–29.3 s（0.68–0.83 MB/s），**约 2 倍** |
| 固态盘吞吐 | 模拟 CDN 40 MB：1/2/4/8/16 线程 = 2.47/4.41/7.68/11.98/18.24 MB/s，与旧实现持平或更好，多线程仍线性 |
| 顺序写断言 | 拦截 `fs.promises.open` 记录写位置：24 次写全部带起始偏移且严格递增、无重叠，最终文件长度与字节数一致 |
| 断点续传 | 中断后保留 `.part` + `.part.json`，续传 `resumed=true`，MD5 与一次完整下载一致 |
| 取消 | 抛「已取消」，半成品与元数据保留可续传，不残留进程 |
| 并发规划 | 0.5/1.2/3/7/50 MB/s → 1/1/1/2/8 连接；用户手动 16 线程 + 0.5 MB/s 盘被压回 1 连接；`0`(关闭) 恒为单流 |
| 批量端到端 | 本地 mock 解析接口 + 3 条链接：首轮 3 条全部成功且字节数全等，次轮 3 条全部跳过（已存在） |
| 真实 Electron 链路 | CDP 注入 `window.sv.download` 下载 6 MB：`ok=true`、`connections=3`、`diskMbps=404.7`、落盘字节数一致；preload 暴露 `probeDisk/defaultDownloadDir/onBatchProgress`；界面无 JS 报错 |

v1.11.0 剪贴板自动识别专项验证（打包版 `dist\win-unpacked\XMAX.exe` + CDP 自动化，18/18 通过）：

| 项目 | 结果 |
| --- | --- |
| preload 与开关 | `window.sv` 就绪；设置页 `#clip-watch` 存在且默认勾选 |
| 后台弹出 | 调用关闭收进托盘后 `visibilityState=hidden`；复制抖音分享文案，2.4 s 内窗口自动回到 `visible` |
| 确认卡内容 | 浮层滑出（`hidden=false` / `show=true`），平台徽章「抖音」，链接精确到 `https://v.douyin.com/iRNBho6u/` |
| 「仅填入」 | 链接写入 `#link-input`，确认卡收起 |
| 其他平台 | B站 `b23.tv` 链接同样触发，徽章「哔哩哔哩」；小红书 `xhslink.com` 徽章「小红书」 |
| 「×」忽略 | 点掉后浮层收起，不再自动弹 |
| 开关生效 | 关掉监听后同一操作不再弹窗；重新打开后能识别到仍在剪贴板里的待处理链接 |
| 不打扰 | 普通文本（无链接）完全不会弹窗 |
| 渲染层 | 全流程无 JS 报错 |

单元测试（`.tmp_bench\clipcheck.js`，假剪贴板注入）：四种平台链接依次命中、同文本不重复、`markHandled` 后不再触发、`setEnabled(false)` 后不触发、`extractUrl` 能剥掉尾部中文标点。

v1.12.0 加速下载专项验证：

内核级（`.tmp_bench\filedl_bench.js`，本地限速 HTTP 源 + 纯 Node，27/27 通过）：

| 项目 | 结果 |
| --- | --- |
| 多连接加速 | 24 MB / 每连接限速 2.1 MB/s：8 连接 1.7 s 完成，MD5 与源一致，远快于单流 |
| 事件序列 | `probe > queued > active > done` 全程正确 |
| Referer | 自动注入链接 origin，服务端 25 个请求全部收到 |
| 已存在 / 覆盖 | 目标文件已存在自动跳过；勾选覆盖重下成功且内容一致 |
| 取消 + 续传 | 40 MB 中途取消，`.part` 保留 20 MB；重新添加后续传完成 `resumed=true`，MD5 与源一致 |
| 单流兑底 | 无 Range / 600 KB 小文件自动回退单流，MD5 一致 |
| 文件名推导 | Content-Disposition（含 RFC 5987 中文）优先；Content-Type 补后缀 `get.pdf`；显式文件名单条生效 |
| 多行排队 | 两条链接逐条下载，内容均与源一致 |

Electron 真实链路（`.tmp_bench\filedl_smoke.js`，开发版 + CDP，14/14 通过）：

| 项目 | 结果 |
| --- | --- |
| preload 桥接 | `window.sv.filedlStart / filedlCancel / filedlCancelAll / filedlSnapshot` 等就绪 |
| 界面 | 侧边栏入口、首页卡片、页面元素齐全，导航可切换 |
| 端到端 | IPC 发起 → 8 MB 多连接（4 连接）→ 落盘 MD5 一致 → 渲染层列表出现「已完成」行 |
| 稳定性 | 全程无 JS 报错；`--user-data-dir` 隔离后与已运行的打包版互不干扰 |

真实公网直链（`.tmp_bench\filedl_real.js`，npmmirror）：

| 项目 | 结果 |
| --- | --- |
| 小文件 | `esbuild-0.24.0.tgz` 30 KB，单流兑底，gzip 头校验 OK |
| 中等文件 | `typescript-5.6.3.tgz` 3.98 MB，与服务器 Content-Length 完全一致 |
| 大文件 | `electron-v33.4.11-win32-x64.zip` 109.7 MB，8 连接完成，ZIP 魔数正确且 73 个条目可完整解包 |

未覆盖：

- 未做代码签名，安装/首次运行会有 SmartScreen 提示。
- PHP / nginx 缺失时「服务看护」会显示异常状态，属预期。
- 快手、小红书解析依赖平台 Cookie（PHP 端为空），成功率受风控影响。
- 视频号解析依赖第三方免费接口 api.bugpk.com（可用性 / 限流不受本软件控制），仅支持公开分享链接；请仅下载本人创作或已获授权的内容。
- 慢盘对比用的 CDN 是本地模拟（每连接限速 2 MB/s），未用真实 B站/抖音 直链复测；网络侧结论以模拟 CDN 为准。
- 加速下载的真实直链验证用的是 npmmirror（对 Range 支持良好）；防盗链严格、需要 Cookie 的站点未实测，遇到时手动填 Referer 或重新获取直链。

---

## 九、已知问题与注意事项

1. **单实例锁**：残留 XMAX/electron 进程会导致开发启动闪退，先 `Get-Process XMAX,electron | Stop-Process -Force`。
2. **便携版每次启动自解压**，首次启动略慢属正常；配置不会丢（存在 `%APPDATA%\XMAX`）。
3. **无边框窗口**：拖动、最大化依赖标题栏自定义按钮，不要删 `app-region: drag` 样式。
4. **解析服务非内置**：桌面端解析仍走 `http://127.0.0.1:8080/api/sv.php`，需电脑上有 PHP + nginx（或 `php -S 127.0.0.1:8080`）。
5. **dist 目录遗留旧版安装包**，交付时只发 1.11.0 即可。
6. **保存目录别放 U 盘 / 移动硬盘**：这类盘顺序写通常只有 3–8 MB/s，且大文件写入时控制器容易报错掉线（本次排查中用户的 `G:` 盘就掉过一次，恢复后盘上留下了 `FOUND.000` 目录）。下载内核已经会把并发压到 1，但物理上限逃不掉——换到本机固态盘是最有效的优化。
7. **并发不是越大越好**：`connections` 保留「自动」即可；手动拉满只会被盘速压回来，快盘上收益也只有前几条连接。
8. **`.part` 文件别手动删**：它是续传的依据，删除等于从头下载。
9. **加速下载的防盗链与时效直链**：Referer 默认取链接域名，个别站点校验完整页面 Referer 或 Cookie 时需在高级选项手动填；带时效签名的直链过期后重试会报 403，重新获取直链即可。

---

## 十、后续建议

1. 配置正式代码签名证书，消除 SmartScreen 提示。
2. 把「服务看护」的依赖路径（PHP/nginx/watchdog）改为可配置，避免换机器后失效。
3. 打包前自动更新侧栏版本号，避免 `package.json` 与界面版本不一致。
4. 解析能力可考虑下沉到本地 Node（像安卓版那样内置），彻底摆脱 PHP 服务依赖；视频号目前依赖第三方免费接口 api.bugpk.com，若上游失效可参考同类方案（微信账号协议 / finder-preview 链接直解）自建。
5. 下载页可加一个「保存盘测速」按钮，把 `disk.probe()` 的结果直接摆在用户眼前——慢盘是这类问题的头号原因，提前让用户看到比事后提示更有效。
6. 慢盘场景可考虑「边下边转存」：先写到本机临时盘再按顺序搬到目标盘，规避 U 盘随机写退化（代价是占一倍临时空间）。
7. 续传目前只认 `etag` + 文件长度，后续可加 `Last-Modified` 与 MD5 校验，防止 CDN 换了内容却续传出错。
8. 加速下载可考虑快盘多条目并行（2–3 条），以及「慢盘中转」——先写本机高速盘再搬到 U 盘（同后续建议 6），彻底绕开慢盘写入瓶颈；还可加下载完成后系统通知。


---

## 十一、开源声明与致谢

XMAX 是一个工具箱壳子，以下核心能力来自现有开源项目，在此申明并致谢；各项目的许可协议归其原作者所有：

| 上游项目 | 用途 | 集成方式 |
| --- | --- | --- |
| [jiuhunwl/short_videos](https://github.com/jiuhunwl/short_videos) | 短视频去水印解析（抖音 / 快手 / 小红书 / B站等直链 PHP 接口） | 本地部署为解析服务，桌面端经 HTTP 调用（默认 `http://127.0.0.1:8080/api/sv.php`） |
| [Hex-Dragon/PCL2](https://github.com/Hex-Dragon/PCL2) | Plain Craft Launcher 2 —— Minecraft 启动器 | 内置官方未修改版本（正式版 2.13.1.1）于 `assets/pcl/`（含其 LICENCE.txt），按轻度使用条款署名分发 |
| [Axolotl-Launcher/Axolotl](https://github.com/Axolotl-Launcher/Axolotl) | 基于 Modrinth App 构建的实例式 Minecraft 启动器 | 约 175 MB，打包时经 `extraResources` 本地提供（不入库），随包发布 |
| [GeoGebra](https://www.geogebra.org/)（[源码](https://github.com/geogebra/geogebra)） | 数学图形计算器 | 集成官方 Apps 部署脚本 `assets/geogebra/deployggb.js` |

其余功能（下载内核、批量任务、剪贴板识别、局域网手机下载、服务看护、中文电码、倒数日历等）为 XMAX 原生实现。


### 许可

- 本仓库自研代码以 MIT 许可发布（仓库根目录 `LICENSE`）；自研代码指 `main.js`、`preload.js`、`renderer/`、`lib/`、`docs/` 等。
- 第三方组件按各自许可分发：short_videos（MIT）、GeoGebra（官方许可条款，非商业免费）、PCL2（自定义《PCL 分发有限许可》）、Axolotl（GPL-3.0-only，desktop packages）；逐项约束见仓库 `THIRD-PARTY-NOTICES.md`。
- 随包分发的 PCL2 为官方未修改版本（正式版 2.13.1.1），按《PCL 分发有限许可》轻度使用条款署名分发。
