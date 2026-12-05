'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const listeners = new Map();

function on(channel, handler) {
  const wrapped = (event, payload) => handler(payload);
  ipcRenderer.on(channel, wrapped);
  listeners.set(handler, { channel, wrapped });
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
    listeners.delete(handler);
  };
}

contextBridge.exposeInMainWorld('sv', {
  // 窗口
  minimize: () => ipcRenderer.invoke('win:minimize'),
  toggleMax: () => ipcRenderer.invoke('win:toggle-max'),
  close: () => ipcRenderer.invoke('win:close'),
  onWindowState: (cb) => on('win:state', cb),
  onNavigate: (cb) => on('app:navigate', cb),
  onConfigChanged: (cb) => on('config:changed', cb),
  launcherStatus: (key) => ipcRenderer.invoke('launcher:status', key),
  launcherLaunch: (key) => ipcRenderer.invoke('launcher:launch', key),
  launcherOpenFolder: (key) => ipcRenderer.invoke('launcher:open-folder', key),

  // 配置 / 剪切板 / 文件
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  readClipboard: () => ipcRenderer.invoke('clip:read'),
  copyText: (text) => ipcRenderer.invoke('clip:write', text),
  clipboardPending: () => ipcRenderer.invoke('clipboard:pending'),
  clipboardHandle: (payload) => ipcRenderer.invoke('clipboard:handle', payload),
  clipboardPeek: () => ipcRenderer.invoke('clipboard:peek'),
  setClipboardWatch: (enabled) => ipcRenderer.invoke('clipboard:set-enabled', enabled),
  onClipboardLink: (cb) => on('clipboard:link', cb),
  onClipboardNotice: (cb) => on('clipboard:notice', cb),
  pickFile: (opts) => ipcRenderer.invoke('dialog:pick-file', opts),
  pickDir: (opts) => ipcRenderer.invoke('dialog:pick-dir', opts),
  reveal: (target) => ipcRenderer.invoke('shell:reveal', target),

  // 解析 / 下载
  parse: (text) => ipcRenderer.invoke('sv:parse', text),

  // 抖音热评（v1.17）：返回按点赞排序的评论列表
  commentsTop: (payload) => ipcRenderer.invoke('cmt:douyin', payload),
  // 评论/弹幕统一入口（v1.18）：自动识别抖音 / B站，B站附带弹幕
  commentsFetch: (payload) => ipcRenderer.invoke('cmt:fetch', payload),
  download: (payload) => ipcRenderer.invoke('sv:download', payload),
  downloadMedia: (payload) => ipcRenderer.invoke('sv:download-media', payload),
  cancelDownload: (taskId) => ipcRenderer.invoke('sv:download-cancel', taskId),
  onDownloadProgress: (cb) => on('download:progress', cb),
  // v1.14：运行中的下载任务（并行任务小窗用）
  onDownloadState: (cb) => on('download:state', cb),
  onDownloadNotice: (cb) => on('download:notice', cb),
  runningDownloads: () => ipcRenderer.invoke('sv:running'),
  probeDisk: (dir) => ipcRenderer.invoke('disk:probe', dir),
  defaultDownloadDir: () => ipcRenderer.invoke('disk:default-dir'),

  // 加速下载（通用文件直链）
  filedlStart: (payload) => ipcRenderer.invoke('filedl:start', payload),
  filedlCancel: (id) => ipcRenderer.invoke('filedl:cancel', id),
  filedlCancelAll: () => ipcRenderer.invoke('filedl:cancel-all'),
  filedlSnapshot: () => ipcRenderer.invoke('filedl:snapshot'),
  onFileDlItem: (cb) => on('filedl:item', cb),
  onFileDlProgress: (cb) => on('filedl:progress', cb),

  // 视频压缩（v1.15）
  vzipStatus: () => ipcRenderer.invoke('vzip:status'),
  vzipGpu: () => ipcRenderer.invoke('vzip:gpu'),
  vzipScan: (opts) => ipcRenderer.invoke('vzip:scan', opts),
  vzipStart: (payload) => ipcRenderer.invoke('vzip:start', payload),
  vzipPause: () => ipcRenderer.invoke('vzip:pause'),
  vzipResume: () => ipcRenderer.invoke('vzip:resume'),
  vzipStop: () => ipcRenderer.invoke('vzip:stop'),
  vzipOutputDir: (root) => ipcRenderer.invoke('vzip:output-dir', root),
  onVzipTask: (cb) => on('vzip:task', cb),
  onVzipLog: (cb) => on('vzip:log', cb),
  onVzipDone: (cb) => on('vzip:done', cb),

  // 任务
  startBatch: (opts) => ipcRenderer.invoke('task:batch', opts),
  startFav: (opts) => ipcRenderer.invoke('task:fav', opts),
  cancelTask: () => ipcRenderer.invoke('task:cancel'),
  runningTask: () => ipcRenderer.invoke('task:running'),
  onTaskLog: (cb) => on('task:log', cb),
  onTaskEvent: (cb) => on('task:event', cb),
  onTaskDone: (cb) => on('task:done', cb),
  onBatchProgress: (cb) => on('batch:progress', cb),

  // 壁纸
  pickWallpaper: () => ipcRenderer.invoke('wall:pick'),
  readWallpaper: (file) => ipcRenderer.invoke('wall:read', file),

  // 任务记录
  listTasks: () => ipcRenderer.invoke('tasks:list'),
  clearTasks: () => ipcRenderer.invoke('tasks:clear'),
  reparseTasks: (payload) => ipcRenderer.invoke('tasks:reparse', payload),
  onTasksChanged: (cb) => on('tasks:changed', cb),

  // 服务
  serviceStatus: () => ipcRenderer.invoke('svc:status'),
  serviceAction: (name) => ipcRenderer.invoke('svc:action', name),
  serviceLogs: (name) => ipcRenderer.invoke('svc:logs', name),

  // 局域网手机下载
  lanStatus: () => ipcRenderer.invoke('lan:status'),
  lanStart: (opts) => ipcRenderer.invoke('lan:start', opts),
  lanStop: () => ipcRenderer.invoke('lan:stop'),

  // 关机清理（v1.16）
  scStatus: () => ipcRenderer.invoke('sc:status'),
  scSchedule: (payload) => ipcRenderer.invoke('sc:schedule', payload),
  scCancel: () => ipcRenderer.invoke('sc:cancel'),
  scScan: (items) => ipcRenderer.invoke('sc:scan', { items }),
  scClean: (items) => ipcRenderer.invoke('sc:clean', { items })
});
