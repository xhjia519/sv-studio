# 第三方组件与许可声明（THIRD-PARTY NOTICES）

本仓库中的 XMAX 自研代码（`main.js`、`preload.js`、`renderer/`、`lib/`、`docs/` 等）以 **MIT 许可**发布（见 [LICENSE](LICENSE)）。仓库及打包版本中包含的第三方项目 / 组件保留其各自的原许可；本文件仅为汇总提示，最终以各项目官方许可文本为准。

## 已随仓库分发的源码 / 资源

### jiuhunwl/short_videos — MIT License

- 用途：短视频去水印解析（抖音 / 快手 / 小红书 / B站等直链 PHP 接口）
- 来源：<https://github.com/jiuhunwl/short_videos>
- 说明：XMAX 通过本地部署的 HTTP 接口调用，不修改其代码；MIT 许可文本见上游仓库。

### GeoGebra Apps 部署脚本 — GeoGebra 许可条款

- 文件：`assets/geogebra/deployggb.js`（官方 Apps 部署脚本）
- 来源：<https://www.geogebra.org/>（源码 <https://github.com/geogebra/geogebra>）
- 说明：GeoGebra 软件按其官方许可条款提供，非商业使用免费；商业用途需向 GeoGebra 获取授权。详见 <https://www.geogebra.org/license>

## 随打包版本分发、不入库的第三方程序

### Plain Craft Launcher 2 — 官方原版（《PCL 分发有限许可》轻度使用）

- 文件：`assets/pcl/`（其 `LICENCE.txt` 原文随包保留）
- 来源：<https://github.com/Hex-Dragon/PCL2>
- 内置版本：正式版 2.13.1.1（构建 408），未做任何修改
- SHA256：`30EB93C62FC51EDE0898648E67455478A3D5A4F279938AE65AEC77B84CB9703F`
- 说明：按《PCL 分发有限许可》的轻度使用条款分发未修改版本：已在 README / 本文档 / 应用内给出署名，且 XMAX 与 PCL 名称无混淆；不用于商业倒卖。

### Axolotl Launcher — GPL-3.0-only（desktop packages）

- 来源：<https://github.com/Axolotl-Launcher/Axolotl>（见其 `COPYING.md`）
- 说明：以未修改的官方桌面包形式随包分发，作为独立进程运行（mere aggregation），不与 XMAX 代码合并或链接；其 `COPYING.md` 与包级许可声明随包保留，Modrinth 品牌元素不受本仓库使用。

## 运行时依赖

- Electron 33（MIT）、electron-builder 25（MIT）：仅作为开发 / 打包依赖经 `node_modules` 提供，不入库。
- XMAX 运行时仅使用 Node.js / Electron 内置模块，无第三方 npm 运行时依赖。
