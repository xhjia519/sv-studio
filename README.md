# XMAX · 个人工具箱

Electron 桌面端（Windows）：短视频解析下载、文件加速下载、视频压缩、评论弹幕、关机清理、Minecraft / Axolotl 启动器、GeoGebra、中文电码、倒数日历、局域网手机下载、服务看护等 17 个工具，无边框窗口 + 托盘常驻。

- 当前版本：v1.18.0（评论解析独立成「评论弹幕」页：抖音热评 + B站热评与弹幕；上一版 v1.17 的「抖音热评」是结果卡弹窗）
- B站评论：未登录时官方只返回前 3 条热门评论，在「偏好设置」里填 SESSDATA 后才按点赞翻页；弹幕不受登录限制（单视频常见 1000+ 条）
- 完整交付文档：[docs/XMAX桌面端-交付文档.md](docs/XMAX桌面端-交付文档.md)
- 开发运行：`npm install` 后 `npm start`（先退出托盘里的 XMAX，否则单实例锁拦截）
- 打包：`npm run dist`（electron-builder portable，产物在 `dist/`）

## 开源声明与致谢

XMAX 的部分核心能力来自现有开源项目，在此申明并致谢；各项目的许可协议归其原作者所有：

| 上游项目 | 用途 | 集成方式 |
| --- | --- | --- |
| [jiuhunwl/short_videos](https://github.com/jiuhunwl/short_videos) | 短视频去水印解析（抖音 / 快手 / 小红书 / B站等直链 PHP 接口） | 本地部署为解析服务，桌面端经 HTTP 调用（默认 `http://127.0.0.1:8080/api/sv.php`） |
| [Hex-Dragon/PCL2](https://github.com/Hex-Dragon/PCL2) | Plain Craft Launcher 2 —— Minecraft 启动器 | 内置官方未修改版本（正式版 2.13.1.1）于 `assets/pcl/`（含其 LICENCE.txt），按轻度使用条款署名分发 |
| [Axolotl-Launcher/Axolotl](https://github.com/Axolotl-Launcher/Axolotl) | 基于 Modrinth App 构建的实例式 Minecraft 启动器 | 约 175 MB，打包时经 `extraResources` 本地提供（不入库），随包发布 |
| [GeoGebra](https://www.geogebra.org/)（[源码](https://github.com/geogebra/geogebra)） | 数学图形计算器 | 集成官方 Apps 部署脚本 `assets/geogebra/deployggb.js` |

其余功能（下载内核、批量任务、剪贴板识别、局域网手机下载、服务看护、中文电码、倒数日历等）为 XMAX 原生实现。

## 许可

- 本仓库自研代码以 [MIT](LICENSE) 许可发布；
- 第三方组件按各自许可分发，逐项约束与合规提示见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)；
- 随包分发的 PCL2 为官方未修改版本（正式版 2.13.1.1），按《PCL 分发有限许可》轻度使用条款署名分发。

> 注意：`assets/axolotl/`（Axolotl 启动器便携版，约 175 MB）不入库，打包前需手动放置到该目录；PCL 已随仓库提供（`assets/pcl/`）。
