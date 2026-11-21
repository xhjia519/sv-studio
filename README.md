# XMAX · 个人工具箱

Electron 桌面端（Windows）：短视频解析下载、文件加速下载、Minecraft / Axolotl 启动器、GeoGebra、中文电码、倒数日历、局域网手机下载、服务看护等 14 个工具，无边框窗口 + 托盘常驻。

- 当前版本：v1.12.0（新增「加速下载」：任意 http(s) 文件直链多线程分片加速下载，断点续传、多行排队）
- 完整交付文档：[docs/XMAX桌面端-交付文档.md](docs/XMAX桌面端-交付文档.md)
- 开发运行：`npm install` 后 `npm start`（先退出托盘里的 XMAX，否则单实例锁拦截）
- 打包：`npm run dist`（electron-builder portable，产物在 `dist/`）

> 注意：`assets/axolotl/`（Axolotl 启动器便携版，约 175 MB）不入库，打包前需手动放置到该目录；PCL 已随仓库提供（`assets/pcl/`）。
