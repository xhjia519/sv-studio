'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const downloader = require('./lib/downloader');
const vzip = require('./lib/vzip');
const service = require('./lib/service');
const lanServer = require('./lib/lanServer');
const shutdownCleaner = require('./lib/shutdownCleaner');
const douyinComments = require('./lib/douyinComments');
const comments = require('./lib/comments');
const biliComments = require('./lib/biliComments');
const diskUtil = require('./lib/disk');
const netUtil = require('./lib/net');
const { FileDl } = require('./lib/filedl');
const { ClipboardWatch } = require('./lib/clipboardWatch');
const { Runner } = require('./lib/runner');
const { TaskStore } = require('./lib/taskStore');

const IS_PACKAGED = app.isPackaged;
const ICON = path.join(__dirname, 'assets', 'icon.png');

const DOWNLOAD_DIR = (() => {
  try {
    return path.join(app.getPath('downloads'), 'XMAX');
  } catch {
    return 'D:\\Downloads';
  }
})();

const CONFIG_DEFAULT = {
  // v2 = v1.10 下载内核重写后的配置结构（并发从固定 4 改为「自动」）
  schemaVersion: 2,
  outDir: DOWNLOAD_DIR,
  sessdata: '',
  lastBatchFile: '',
  batchOutDir: DOWNLOAD_DIR,
  delay: 1,
  max: 0,
  force: false,
  withTitle: true,
  favOutDir: DOWNLOAD_DIR,
  // 「加速下载」的保存目录（v1.12）：独立于解析下载，默认同一位置
  fileOutDir: DOWNLOAD_DIR,
  apiBase: 'http://127.0.0.1:8080/api/sv.php',
  closeToTray: true,
  // 窗口在后台时监听剪贴板，发现分享链接就弹出来问一句
  clipboardWatch: true,
  theme: {
    wallpaper: 'system',
    blur: 18,
    custom: ''
  },
  lan: {
    enabled: false,
    port: 8765
  },
  download: {
    connections: -1,
    // v1.14 画质档位：'' = 原画（默认）；'1080p' / '720p' / '540p' 按解析服务给出的档位取流
    quality: ''
  },
  // v1.15：视频压缩（由 video_zipper 原生移植），沿用其默认策略
  videoZip: {
    thresholdMb: 500,
    profile: 'balanced',
    container: 'mkv',
    recursive: true,
    useGpu: false,
    outputMode: 'auto',
    outputDir: '',
    originalAction: 'keep',
    transcodePcmAudio: true,
    verifyVmaf: false,
    skipLowBitrate: true,
    maxConcurrencyCpu: 1,
    maxConcurrencyGpu: 2,
    ffmpegDir: '',
    lastFolder: ''
  }
};

let win = null;
let tray = null;
let quitting = false;
let shuttingDown = false;
let trayTipShown = false;
let pendingPage = null;
let config = null;
let tasks = null;
let reparseActive = false;

// 通用文件加速下载队列（v1.12）：事件经 send() 推给渲染层
const filedl = new FileDl();

// 视频压缩队列（v1.15）：由 video_zipper 原生移植，初始化延后到配置加载后
let vzipScheduler = null;

function configPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function loadConfig() {
  try {
    const saved = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    config = Object.assign({}, CONFIG_DEFAULT, saved);
    config.theme = Object.assign({}, CONFIG_DEFAULT.theme, saved.theme || {});
    config.lan = Object.assign({}, CONFIG_DEFAULT.lan, saved.lan || {});
    config.download = Object.assign({}, CONFIG_DEFAULT.download, saved.download || {});
    config.videoZip = Object.assign({}, CONFIG_DEFAULT.videoZip, saved.videoZip || {});

    // v1.10 迁移：旧版把并发写死成 4 且不做磁盘探测，在 U 盘上越加线程越慢。
    // 升级后统一改成「自动」；用户明确选过 0（关闭）/8/16 的保持原样。
    if (Number(saved.schemaVersion || 0) < 2) {
      if (Number(config.download.connections) === 4) config.download.connections = -1;
      config.schemaVersion = 2;
      try {
        fs.writeFileSync(configPath(), JSON.stringify(config, null, 2), 'utf8');
      } catch { /* 只读环境就算了，下次保存会带上 */ }
    }
  } catch {
    config = JSON.parse(JSON.stringify(CONFIG_DEFAULT));
  }
  return config;
}

function saveConfig(patch) {
  const next = Object.assign({}, patch || {});
  if (next.theme) next.theme = Object.assign({}, config.theme, next.theme);
  if (next.lan) next.lan = Object.assign({}, config.lan, next.lan);
  if (next.download) next.download = Object.assign({}, config.download, next.download);
  if (next.videoZip) next.videoZip = Object.assign({}, config.videoZip, next.videoZip);
  config = Object.assign({}, config, next);
  try {
    fs.writeFileSync(configPath(), JSON.stringify(config, null, 2), 'utf8');
  } catch (err) {
    console.error('保存配置失败', err);
  }
  return config;
}

function applyApiBase() {
  if (config && config.apiBase) {
    downloader.setApiBase(config.apiBase);
    if (runner) runner.setApiBase(config.apiBase);
  }
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1060,
    height: 720,
    minWidth: 900,
    minHeight: 620,
    frame: false,
    show: false,
    title: 'XMAX',
    icon: ICON,
    backgroundColor: '#14161b',
    backgroundMaterial: 'acrylic',
    roundedCorners: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  // 无边框窗口下尽量启用 Win11 系统级亚克力（失败时由 CSS 兜底）
  try { win.setBackgroundMaterial('acrylic'); } catch { /* 旧系统忽略 */ }

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.once('did-finish-load', () => {
    if (pendingPage) {
      send('app:navigate', { page: pendingPage });
      pendingPage = null;
    }
    if (clipPending) send('clipboard:link', clipPending);
  });

  // 关闭窗口时收进托盘，保持后台服务（如需退出走托盘菜单）
  win.on('close', (event) => {
    if (quitting || (config && config.closeToTray === false)) return;
    event.preventDefault();
    win.hide();
    showTrayTip();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  win.on('maximize', () => send('win:state', { maximized: true }));
  win.on('unmaximize', () => send('win:state', { maximized: false }));
  win.on('closed', () => {
    win = null;
    // 隐藏的评论窗口不算主窗口：主窗口关了必须一起收，否则 window-all-closed 永远不会触发
    try { douyinComments.dispose(); } catch { /* ignore */ }
  });
}

function showWindow(page) {
  if (!win) {
    pendingPage = page || null;
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (page) send('app:navigate', { page });
}

function showTrayTip() {
  if (trayTipShown || !tray) return;
  trayTipShown = true;
  try {
    tray.displayBalloon({
      title: 'XMAX 仍在后台运行',
      content: '窗口已收进托盘，单击托盘图标即可重新打开。'
    });
  } catch { /* 部分系统不支持气泡 */ }
}

/* ---------------- 后台剪贴板监听 ---------------- */
let clipWatch = null;
let clipPending = null;
let clipTopTimer = null;

function windowInBackground() {
  if (!win || win.isDestroyed()) return true;
  if (!win.isVisible() || win.isMinimized()) return true;
  return !win.isFocused();
}

/**
 * 从托盘 / 后台状态把窗口弹到用户眼前，并把链接交给渲染层做「确认下载」。
 * 置顶只保持 2.6 秒：足够抢到焦点，又不会让窗口赖在最前面。
 */
function revealForClipboard(payload) {
  clipPending = payload;
  if (!config || config.clipboardWatch === false) return;

  showWindow('parse');

  if (win && !win.isDestroyed()) {
    try {
      win.setAlwaysOnTop(true, 'floating');
      if (clipTopTimer) clearTimeout(clipTopTimer);
      clipTopTimer = setTimeout(() => {
        try { win.setAlwaysOnTop(false); } catch { /* ignore */ }
      }, 2600);
    } catch { /* 部分环境不支持置顶 */ }
    try { win.flashFrame(true); } catch { /* ignore */ }
  }

  send('clipboard:link', payload);

  if (tray) {
    try {
      tray.displayBalloon({
        title: `剪贴板检测到${payload.platform}链接`,
        content: '窗口已弹出，确认后即可下载。'
      });
    } catch { /* ignore */ }
  }
}

function startClipboardWatch() {
  clipWatch = new ClipboardWatch({
    enabled: !config || config.clipboardWatch !== false,
    shouldNotify: () => windowInBackground(),
    onLink: (payload) => revealForClipboard(payload)
  });
  clipWatch.start();
}

function createTray() {
  const trayIcon = path.join(__dirname, 'assets', 'icon-32.png');
  const img = nativeImage.createFromPath(fs.existsSync(trayIcon) ? trayIcon : ICON);
  tray = new Tray(img);
  tray.setToolTip('XMAX · 个人工具箱');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 XMAX', click: () => showWindow() },
    { label: '短视频下载', click: () => showWindow('parse') },
    {
      label: '从剪贴板解析',
      click: () => {
        const hit = clipWatch ? clipWatch.peek() : null;
        if (!hit) {
          showWindow('parse');
          send('clipboard:notice', { message: '剪贴板里没有识别到受支持的分享链接' });
          return;
        }
        revealForClipboard({ text: hit.text, url: hit.url, platform: hit.platform, at: Date.now() });
      }
    },
    { label: '手机下载', click: () => showWindow('lan') },
    { label: 'Minecraft 启动器（PCL）', click: () => showWindow('minecraft') },
    { label: 'Axolotl 启动器', click: () => showWindow('axolotl') },
    { type: 'separator' },
    {
      label: '关闭窗口时收进托盘',
      type: 'checkbox',
      checked: !config || config.closeToTray !== false,
      click: (item) => {
        saveConfig({ closeToTray: item.checked });
        send('config:changed', config);
      }
    },
    { type: 'separator' },
    {
      label: '退出 XMAX',
      click: () => {
        quitting = true;
        app.quit();
      }
    }
  ]));
  tray.on('click', () => showWindow());
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (clipWatch) clipWatch.stop();
  if (clipTopTimer) clearTimeout(clipTopTimer);
  if (runner) runner.cancelAll();
  filedl.cancelAll();
  lanServer.stop();
  try { douyinComments.dispose(); } catch { /* ignore */ }
  try { netUtil.destroyAgents(); } catch { /* ignore */ }
  if (tray) {
    tray.destroy();
    tray = null;
  }
  app.quit();
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.setAppUserModelId('com.xmax.toolbox');
  app.whenReady().then(() => {
    loadConfig();
    tasks = new TaskStore(path.join(app.getPath('userData'), 'tasks.json'));
    vzipScheduler = new vzip.VzipScheduler({
      getConfig: () => config.videoZip || {},
      userDataDir: app.getPath('userData'),
      trash: async (target) => {
        try { await shell.trashItem(target); return true; } catch { return false; }
      },
      onTask: (task) => send('vzip:task', task),
      onLog: (line) => send('vzip:log', line),
      onFinished: (summary) => send('vzip:done', summary)
    });
    applyApiBase();
    createWindow();
    createTray();
    autoStartLan();
    startClipboardWatch();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else showWindow();
    });
  });
}

app.on('before-quit', () => { quitting = true; });

app.on('window-all-closed', () => {
  if (!quitting && config && config.closeToTray !== false) return;
  shutdown();
});

// ---------------- 窗口控制 ----------------
ipcMain.handle('win:minimize', () => win && win.minimize());
ipcMain.handle('win:toggle-max', () => {
  if (!win) return false;
  if (win.isMaximized()) { win.unmaximize(); return false; }
  win.maximize(); return true;
});
ipcMain.handle('win:close', () => win && win.close());

// ---------------- 游戏启动器（内置 PCL / Axolotl） ----------------
const LAUNCHERS = {
  pcl: { name: 'PCL', dirName: 'pcl', exe: 'Plain Craft Launcher 2.exe' },
  axolotl: { name: 'Axolotl', dirName: 'axolotl', exe: 'Axolotl Launcher.exe' }
};

function launcherSrc(key) {
  const bundled = path.join(process.resourcesPath, key);
  if (IS_PACKAGED && fs.existsSync(bundled)) return bundled;
  return path.join(__dirname, 'assets', key);
}

function launcherDir(key) {
  try {
    return path.join(app.getPath('userData'), LAUNCHERS[key].dirName);
  } catch {
    return '';
  }
}

function launcherRunning(exe) {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/FO', 'CSV', '/NH'], { windowsHide: true }, (err, stdout) => {
      if (err) return resolve(false);
      resolve(String(stdout).toLowerCase().includes(exe.toLowerCase()));
    });
  });
}

// 首次运行时把启动器复制到可写目录，升级时覆盖程序文件但保留用户数据
async function ensureLauncher(key) {
  const meta = LAUNCHERS[key];
  const dir = launcherDir(key);
  const src = launcherSrc(key);
  if (!meta || !dir || !fs.existsSync(src)) return '';
  const target = path.join(dir, meta.exe);
  const marker = path.join(dir, '.xmax-version');
  let installed = '';
  try { installed = fs.readFileSync(marker, 'utf8').trim(); } catch { /* 首次安装 */ }
  if (installed !== app.getVersion() || !fs.existsSync(target)) {
    fs.mkdirSync(dir, { recursive: true });
    await fs.promises.cp(src, dir, { recursive: true, force: true });
    fs.writeFileSync(marker, app.getVersion());
  }
  return target;
}

ipcMain.handle('launcher:status', async (event, key) => {
  const meta = LAUNCHERS[key];
  if (!meta) return { dir: '', installed: false, running: false };
  const dir = launcherDir(key);
  const exe = dir ? path.join(dir, meta.exe) : '';
  return {
    name: meta.name,
    dir,
    installed: Boolean(exe && fs.existsSync(exe)),
    running: await launcherRunning(meta.exe)
  };
});

ipcMain.handle('launcher:launch', async (event, key) => {
  const meta = LAUNCHERS[key];
  if (!meta) return { ok: false, msg: '未知启动器' };
  try {
    const exe = await ensureLauncher(key);
    if (!exe || !fs.existsSync(exe)) return { ok: false, msg: '启动器文件缺失，请重新安装 XMAX' };
    // 用 ShellExecute 启动，确保退出 XMAX 后游戏/启动器仍独立运行
    const err = await shell.openPath(exe);
    if (err) return { ok: false, msg: err };
    return { ok: true, running: await launcherRunning(meta.exe) };
  } catch (err) {
    return { ok: false, msg: err.message };
  }
});

ipcMain.handle('launcher:open-folder', async (event, key) => {
  if (!LAUNCHERS[key]) return { ok: false };
  await ensureLauncher(key);
  const dir = launcherDir(key);
  if (!dir) return { ok: false };
  const err = await shell.openPath(dir);
  return { ok: !err, msg: err || '' };
});


// ---------------- 剪贴板 ----------------
ipcMain.handle('clipboard:pending', () => clipPending);
ipcMain.handle('clipboard:handle', (event, payload) => {
  clipPending = null;
  if (clipWatch && payload && payload.text) clipWatch.markHandled(payload.text);
  if (win && !win.isDestroyed()) {
    try { win.flashFrame(false); } catch { /* ignore */ }
  }
  return true;
});
ipcMain.handle('clipboard:peek', () => (clipWatch ? clipWatch.peek() : null));
ipcMain.handle('clipboard:set-enabled', (event, enabled) => {
  const next = enabled !== false;
  saveConfig({ clipboardWatch: next });
  if (clipWatch) clipWatch.setEnabled(next);
  send('config:changed', config);
  return next;
});

// ---------------- 配置 ----------------
ipcMain.handle('config:get', () => config);
ipcMain.handle('config:set', (event, patch) => {
  const next = saveConfig(patch);
  applyApiBase();
  if (next && Object.prototype.hasOwnProperty.call(patch || {}, 'clipboardWatch') && clipWatch) {
    clipWatch.setEnabled(next.clipboardWatch !== false);
  }
  return next;
});

// ---------------- 壁纸 ----------------
const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp'
};

function imageDataUrl(file) {
  const ext = path.extname(file).toLowerCase();
  if (!MIME[ext]) throw new Error('仅支持 PNG / JPG / WEBP / GIF / BMP 图片');
  const stat = fs.statSync(file);
  if (stat.size > 24 * 1024 * 1024) throw new Error('图片超过 24 MB，请换一张更小的');
  return `data:${MIME[ext]};base64,${fs.readFileSync(file).toString('base64')}`;
}

ipcMain.handle('wall:pick', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: '选择背景图片',
    defaultPath: 'D:\\Downloads',
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
    properties: ['openFile']
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const file = res.filePaths[0];
  try {
    return { path: file, dataUrl: imageDataUrl(file) };
  } catch (err) {
    throw new Error(err.message);
  }
});

ipcMain.handle('wall:read', async (event, file) => {
  if (!file) return null;
  try {
    return imageDataUrl(file);
  } catch {
    return null;
  }
});

// ---------------- 剪切板 / 文件对话框 ----------------
ipcMain.handle('clip:read', () => clipboard.readText());
ipcMain.handle('clip:write', (event, text) => clipboard.writeText(String(text || '')));
ipcMain.handle('dialog:pick-file', async (event, opts = {}) => {
  const res = await dialog.showOpenDialog(win, {
    title: opts.title || '选择文件',
    defaultPath: opts.defaultPath || 'D:\\tools',
    filters: opts.filters || [{ name: '文本列表', extensions: ['txt'] }],
    properties: ['openFile']
  });
  return res.canceled ? null : res.filePaths[0];
});
ipcMain.handle('dialog:pick-dir', async (event, opts = {}) => {
  const res = await dialog.showOpenDialog(win, {
    title: opts.title || '选择输出目录',
    defaultPath: opts.defaultPath || 'D:\\Downloads',
    properties: ['openDirectory', 'createDirectory']
  });
  return res.canceled ? null : res.filePaths[0];
});
ipcMain.handle('shell:reveal', async (event, target) => {
  if (!target) return false;
  try {
    const stat = fs.statSync(target);
    if (stat.isDirectory()) { await shell.openPath(target); return true; }
    shell.showItemInFolder(target);
    return true;
  } catch {
    return false;
  }
});

// ---------------- 解析 / 下载 ----------------
const downloading = new Map();

// 运行中的下载任务登记表（v1.14）：解析下载开始新任务时旧的转后台继续，
// 界面只跟最新一条，其余的只有这里知道。渲染层据此画「并行任务」小窗。
const runningDownloads = new Map();

function dlState(payload) {
  send('download:state', payload);
}

function beginDownload(taskId, meta) {
  runningDownloads.set(taskId, Object.assign({ taskId }, meta));
  dlState(Object.assign({ taskId, phase: 'start' }, meta));
}

function endDownload(taskId, result) {
  const meta = runningDownloads.get(taskId) || {};
  runningDownloads.delete(taskId);
  dlState(Object.assign({ taskId, phase: 'end', name: meta.name || '' }, result));
}

// 进度合并节流：多分片并发时 onProgress 调用很密，
// 直接逐条 send 会把渲染进程的 IPC 队列打满造成界面卡顿。
const PROGRESS_IPC_MS = 120;
const progressBuffer = new Map();

function shipProgress(taskId, payload) {
  if (!win || win.isDestroyed()) return;
  const now = Date.now();
  const last = progressBuffer.get(taskId);
  const isFinal = payload.percent === 100;
  if (last && !isFinal && now - last < PROGRESS_IPC_MS) return;
  progressBuffer.set(taskId, now);
  send('download:progress', Object.assign({ taskId }, payload));
}

ipcMain.handle('sv:parse', async (event, text) => {
  const data = await downloader.parseShare(text);
  // 解析成功就先在后台把评论窗口热起来，点「看热评」就不用再等它加载
  if (data && /抖音/.test(data.platform || '')) {
    try { douyinComments.warm(); } catch { /* ignore */ }
  }
  return data;
});
ipcMain.handle('sv:running', () => [...runningDownloads.values()]);

// 评论/弹幕：抖音借常驻隐藏窗口拿 Cookie 调官方评论接口，B站走 Node 直连并附带弹幕
ipcMain.handle('cmt:douyin', async (event, payload = {}) => douyinComments.topComments({
  text: payload.text,
  limit: payload.limit,
  maxPages: payload.maxPages
}));

ipcMain.handle('cmt:fetch', async (event, payload = {}) => {
  // 复用解析下载里那个 SESSDATA：有登录态时 B 站才放开评论翻页
  if (config.sessdata) biliComments.setCookie(config.sessdata);
  return comments.fetchComments({
    text: payload.text,
    limit: payload.limit,
    maxPages: payload.maxPages,
    danmakuLimit: payload.danmakuLimit,
    withReply: payload.withReply
  });
});

/**
 * 断线重连（v1.14）：手里只有一条带时效签名的直链，下久了必然过期。
 * 这里用原始分享链接重新解析，按用户当前画质档位取新直链，交给下载层续传。
 * 拿不到（没传分享链接 / 解析失败）就返回 null，让下载层按原错误收场。
 */
function makeUrlRefresher(taskId, payload) {
  const sourceUrl = String(payload.sourceUrl || '').trim();
  if (!/^https?:\/\//i.test(sourceUrl)) return null;
  const quality = String(payload.quality || '').trim() ||
    ((config.download && config.download.quality) || '');
  return async () => {
    const media = await downloader.parseShare(sourceUrl);
    const picked = downloader.pickQuality(media, quality);
    const url = picked && picked.url ? picked.url : (media && media.url) || '';
    if (!url) throw new Error('重新解析没有拿到可用直链');
    send('download:notice', { taskId, text: '已重新解析 · 继续断点续传' });
    return url;
  };
}

ipcMain.handle('sv:download', async (event, payload) => {
  const taskId = payload.taskId || `dl-${Date.now()}`;
  const token = { aborted: false };
  downloading.set(taskId, token);
  beginDownload(taskId, {
    source: 'parse',
    name: payload.filename || '视频',
    total: 0
  });
  try {
    const result = await downloader.downloadFile({
      url: payload.url,
      outDir: payload.outDir,
      filename: payload.filename,
      connections: payload.connections != null ? Number(payload.connections) : (config.download.connections != null ? config.download.connections : -1),
      signal: token,
      onProgress: (p) => shipProgress(taskId, p),
      resolveUrl: makeUrlRefresher(taskId, payload),
      onNotice: (text) => send('download:notice', { taskId, text })
    });
    endDownload(taskId, { ok: true, path: result.path, bytes: result.bytes });
    return Object.assign({ ok: true, taskId }, result);
  } catch (err) {
    endDownload(taskId, { ok: false, error: err && err.message ? err.message : String(err) });
    throw err;
  } finally {
    downloading.delete(taskId);
    progressBuffer.delete(taskId);
  }
});

ipcMain.handle('sv:download-media', async (event, payload) => {
  const taskId = payload.taskId || `media-${Date.now()}`;
  const token = { aborted: false };
  downloading.set(taskId, token);
  // 图集里的图片又多又快，不往「并行任务」里灌；实况视频和普通视频一样登记
  const isVideo = payload.kind !== 'image';
  if (isVideo) beginDownload(taskId, { source: 'parse', name: payload.filename || '视频', total: 0 });
  try {
    const result = await downloader.downloadMedia({
      url: payload.url,
      outDir: payload.outDir,
      filename: payload.filename,
      kind: payload.kind,
      connections: payload.connections != null ? Number(payload.connections) : (config.download.connections != null ? config.download.connections : -1),
      signal: token,
      onProgress: (p) => shipProgress(taskId, p)
    });
    if (isVideo) endDownload(taskId, { ok: true, path: result.path, bytes: result.bytes });
    return Object.assign({ ok: true, taskId }, result);
  } catch (err) {
    if (isVideo) endDownload(taskId, { ok: false, error: err && err.message ? err.message : String(err) });
    throw err;
  } finally {
    downloading.delete(taskId);
    progressBuffer.delete(taskId);
  }
});

ipcMain.handle('sv:download-cancel', (event, taskId) => {
  const token = downloading.get(taskId);
  if (token) {
    token.aborted = true;
    if (token.reqs) {
      token.reqs.forEach((req) => {
        try { req.destroy(); } catch { /* ignore */ }
      });
    }
  }
  return !!token;
});

// 让界面能提示"保存目录是慢速移动盘"，并提供一键切回本地固态盘
const SYSTEM_DOWNLOAD_DIR = DOWNLOAD_DIR;

ipcMain.handle('disk:probe', async (event, dir) => {
  try {
    const info = await diskUtil.probe(dir || config.outDir || DOWNLOAD_DIR);
    return info || { mbps: null };
  } catch {
    return { mbps: null };
  }
});

ipcMain.handle('disk:default-dir', () => SYSTEM_DOWNLOAD_DIR);

// ---------------- 加速下载（通用文件直链，v1.12） ----------------
filedl.onItem((item) => send('filedl:item', item));
filedl.onProgress((item) => {
  // accelerator 已把进度事件限到 200ms/次且队列逐条执行，直接透传即可
  send('filedl:progress', item);
});

ipcMain.handle('filedl:start', (event, payload = {}) => {
  const outDir = payload.outDir || (config && config.fileOutDir) || DOWNLOAD_DIR;
  return filedl.start({
    urls: payload.urls,
    outDir,
    referer: String(payload.referer || '').trim(),
    filename: String(payload.filename || '').trim(),
    connections: payload.connections != null
      ? Number(payload.connections)
      : (config && config.download && config.download.connections != null ? config.download.connections : -1),
    force: !!payload.force
  });
});

ipcMain.handle('filedl:cancel', (event, id) => filedl.cancel(id));
ipcMain.handle('filedl:cancel-all', () => {
  filedl.cancelAll();
  return true;
});
ipcMain.handle('filedl:snapshot', () => filedl.snapshot());

// ---------------- 视频压缩（v1.15，video_zipper 原生移植） ----------------
function vzipTools() {
  const cfg = config && config.videoZip ? config.videoZip : CONFIG_DEFAULT.videoZip;
  const appDir = process.resourcesPath || path.join(__dirname, '..');
  const ffmpeg = vzip.resolveTool('ffmpeg', cfg.ffmpegDir, appDir);
  const ffprobe = vzip.resolveTool('ffprobe', cfg.ffmpegDir, appDir);
  if (vzipScheduler) vzipScheduler.setTools(ffmpeg, ffprobe);
  return { ffmpeg, ffprobe };
}

ipcMain.handle('vzip:status', () => vzipTools());

ipcMain.handle('vzip:gpu', async () => {
  const tools = vzipTools();
  if (!tools.ffmpeg) throw new Error('未找到 ffmpeg，无法检测硬件编码器');
  const result = await vzip.detectGpuEncoder(tools.ffmpeg);
  if (vzipScheduler) vzipScheduler.setGpuEncoder(result.encoder);
  return result;
});

ipcMain.handle('vzip:scan', async (event, opts = {}) => {
  const root = String(opts.root || (config.videoZip && config.videoZip.lastFolder) || '').trim();
  if (!root) throw new Error('请先选择要扫描的文件夹');
  const cfg = config.videoZip || CONFIG_DEFAULT.videoZip;
  const tasks = await vzip.scanFolder(
    root,
    opts.thresholdMb != null ? Number(opts.thresholdMb) : cfg.thresholdMb,
    opts.recursive != null ? !!opts.recursive : cfg.recursive !== false
  );
  if (opts.saveLastFolder !== false) saveConfig({ videoZip: { lastFolder: root } });
  return { root, tasks };
});

ipcMain.handle('vzip:start', (event, payload = {}) => {
  if (!vzipScheduler) throw new Error('视频压缩模块尚未就绪');
  const tools = vzipTools();
  if (!tools.ffmpeg || !tools.ffprobe) throw new Error('未找到 ffmpeg / ffprobe，请在设置里指定所在目录');
  return vzipScheduler.start(payload.tasks || [], payload.root || '');
});

ipcMain.handle('vzip:pause', () => (vzipScheduler ? vzipScheduler.pause() : false));
ipcMain.handle('vzip:resume', () => (vzipScheduler ? vzipScheduler.resume() : false));
ipcMain.handle('vzip:stop', () => (vzipScheduler ? vzipScheduler.stop() : false));

ipcMain.handle('vzip:output-dir', (event, root) => (
  vzip.outputRootFor(String(root || ''), config.videoZip || CONFIG_DEFAULT.videoZip)
));

// ---------------- 任务（批量 / 收藏夹） ----------------
let lastBatchProgress = 0;
const BATCH_PROGRESS_MS = 150;

const runner = new Runner({
  apiBase: CONFIG_DEFAULT.apiBase,
  onLog: (payload) => send('task:log', payload),
  onProgress: (p) => {
    const now = Date.now();
    if (p.percent !== 100 && now - lastBatchProgress < BATCH_PROGRESS_MS) return;
    lastBatchProgress = now;
    send('batch:progress', p);
  },
  onEvent: (payload) => {
    if (payload.type === 'batch' && payload.kind === 'item') {
      if (payload.status === 'fail') {
        if (tasks) {
          tasks.add({
            link: payload.link,
            status: 'fail',
            message: payload.message,
            source: reparseActive ? 'reparse' : 'batch'
          });
        }
      } else if (!reparseActive && tasks) {
        tasks.add({
          title: payload.title,
          status: payload.status,
          size: payload.size,
          source: 'batch'
        });
      }
      if (tasks) send('tasks:changed', tasks.listAll());
    }
    if (payload.type === 'batch' && payload.kind === 'summary') {
      if (tasks) tasks.finishRetrying(true);
      reparseActive = false;
      if (tasks) send('tasks:changed', tasks.listAll());
    }
    send('task:event', payload);
  },
  onDone: (payload) => {
    if (payload.type === 'batch' && tasks) {
      tasks.finishRetrying(!payload.cancelled && payload.code === 0);
      reparseActive = false;
      send('tasks:changed', tasks.listAll());
    }
    send('task:done', payload);
  }
});

ipcMain.handle('task:batch', async (event, opts) => {
  reparseActive = false;
  return runner.startBatch(Object.assign({
    apiBase: config.apiBase,
    quality: (config.download && config.download.quality) || ''
  }, opts));
});
ipcMain.handle('task:fav', async (event, opts) => {
  return runner.startFav(opts);
});
ipcMain.handle('task:cancel', () => runner.cancelCurrent());
ipcMain.handle('task:running', () => runner.describe());

// ---------------- 任务记录 / 一键重解析 ----------------
ipcMain.handle('tasks:list', () => (tasks ? tasks.listAll() : { items: [], stats: {} }));
ipcMain.handle('tasks:clear', () => {
  if (tasks) tasks.clear();
  return tasks ? tasks.listAll() : { items: [], stats: {} };
});
ipcMain.handle('tasks:reparse', async (event, payload = {}) => {
  const picked = Array.isArray(payload.links) && payload.links.length
    ? payload.links
    : (tasks ? tasks.failedLinks() : []);
  const links = [...new Set(picked.filter((u) => /^https?:\/\//i.test(String(u || ''))))];
  if (!links.length) throw new Error('没有可重新解析的失败任务');

  const file = path.join(app.getPath('userData'), 'reparse_links.txt');
  fs.writeFileSync(file, `${links.join('\n')}\n`, 'utf8');
  if (tasks) tasks.markRetrying(links);

  reparseActive = true;
  const res = runner.startBatch({
    txt: file,
    outDir: config.batchOutDir,
    delay: config.delay,
    force: false,
    noIndex: true,
    apiBase: config.apiBase,
    quality: (config.download && config.download.quality) || ''
  });
  send('tasks:changed', tasks ? tasks.listAll() : { items: [], stats: {} });
  return Object.assign({ count: links.length, file }, res);
});

// ---------------- 服务看护 ----------------
ipcMain.handle('svc:status', async () => service.status());
ipcMain.handle('svc:action', async (event, action) => service.action(action));
ipcMain.handle('svc:logs', async (event, name) => service.tailLogs(name));

// ---------------- 局域网手机下载 ----------------
ipcMain.handle('lan:status', () => lanServer.status());

ipcMain.handle('lan:start', async (event, opts = {}) => {
  const wanted = Number(opts.port || (config.lan && config.lan.port) || lanServer.DEFAULT_PORT);
  const port = Number.isFinite(wanted) && wanted >= 1024 && wanted <= 65535 ? Math.round(wanted) : lanServer.DEFAULT_PORT;
  const res = await lanServer.start({ port });
  saveConfig({ lan: { enabled: true, port } });
  return res;
});

ipcMain.handle('lan:stop', async () => {
  const res = await lanServer.stop();
  saveConfig({ lan: { enabled: false } });
  return res;
});

// ---------------- 关机清理（v1.16） ----------------
ipcMain.handle('sc:status', () => shutdownCleaner.status());
ipcMain.handle('sc:schedule', (event, payload = {}) => shutdownCleaner.schedule(payload));
ipcMain.handle('sc:cancel', () => shutdownCleaner.cancel());
ipcMain.handle('sc:scan', (event, payload = {}) => shutdownCleaner.scan(payload));
ipcMain.handle('sc:clean', (event, payload = {}) => shutdownCleaner.clean(payload));

async function autoStartLan() {
  if (!config || !config.lan || !config.lan.enabled) return;
  try {
    await lanServer.start({ port: config.lan.port || lanServer.DEFAULT_PORT });
  } catch (err) {
    console.error('局域网服务启动失败：', err.message);
  }
}
