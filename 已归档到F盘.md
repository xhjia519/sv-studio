# 此项目已归档到 F 盘

- **归档位置**：`F:\workplaces\sv-studio`
- **归档时间**：2026-12-05 22:47（v1.18.0）
- **本目录状态**：保留原地，作为开发副本（只复制，未删除）

## 归档内容

源码与资源：`main.js`、`preload.js`、`lib/`、`renderer/`、`docs/`、`assets/`（含 axolotl、PCL2）、`package.json`、`.git`

## 归档里没有的东西（可重建）

| 目录 | 原因 |
| --- | --- |
| `node_modules/` | 依赖，`npm install` 可重装 |
| `dist/` | 打包产物（4.2 GB 安装包），`npm run dist` 可重建 |
| `.tmp_bench/` | 临时测试脚本 |
| `.backup-1.11.0/` | 旧版本备份 |

F 盘那份要直接跑起来，先执行：

```bash
cd F:\workplaces\sv-studio
npm install
npm start
```

## 注意事项

F 盘是机械/慢速盘，大文件读写明显慢于 D 盘。日常开发建议仍在 D 盘进行，改完同步到 F 归档。

GitHub 远端：<https://github.com/xhjia519/sv-studio>
