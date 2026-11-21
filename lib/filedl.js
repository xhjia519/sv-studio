'use strict';

/**
 * 通用「加速下载」（v1.12 新增）：
 * 把 v1.10 的多连接分片下载内核（accelerator）开放给任意 http(s) 文件直链，
 * 不依赖解析服务——安装包、压缩包、音视频等任意大文件都能吃到
 * 多线程分片并发、磁盘感知限流、keep-alive 连接复用与断点续传。
 *
 * 设计要点：
 * - 文件名推导：显式指定 > Content-Disposition > URL 路径名 > file-时间戳；
 *   缺扩展名时按 Content-Type 补常见后缀（绝不补 .html，那多半是错误页）。
 * - Referer：显式指定 > 链接 origin。防盗链 CDN 靠它避免 403。
 * - 已存在跳过：目标文件已存在且未勾选覆盖 → skip；存在 .part 断点 → 续传。
 * - 队列逐条下载：单条内部已是多连接并发，再并行多条只会互相抢带宽。
 * - 取消保留 .part，重新添加同一链接即可从断点继续。
 */

const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');

const accelerator = require('./accelerator');
const net = require('./net');
const disk = require('./disk');
const downloader = require('./downloader');

const NAME_MAX = 120;
const PROBE_TIMEOUT_MS = 15000;

// 常见 Content-Type → 扩展名（仅用于给无后缀的 URL 补全名；octet-stream / html 不猜）
const EXT_BY_TYPE = {
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'application/x-7z-compressed': '7z',
  'application/x-rar-compressed': 'rar',
  'application/gzip': 'gz',
  'application/x-gzip': 'gz',
  'application/x-tar': 'tar',
  'application/pdf': 'pdf',
  'application/x-msdownload': 'exe',
  'application/x-msi': 'msi',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/flac': 'flac',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
  'video/mp4': 'mp4',
  'video/x-matroska': 'mkv',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-msvideo': 'avi',
  'video/x-flv': 'flv',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'text/plain': 'txt',
  'text/csv': 'csv'
};

function sanitizeName(raw, fallback) {
  let s = String(raw || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^_+|_+$/g, '');
  if (!s) s = fallback || '';
  if (s.length > NAME_MAX) {
    const ext = path.extname(s);
    s = ext && ext.length < 12 ? s.slice(0, NAME_MAX - ext.length) + ext : s.slice(0, NAME_MAX);
    s = s.replace(/^_+|_+$/g, '');
  }
  return s;
}

function nameFromUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    const parts = decodeURIComponent(u.pathname || '').replace(/\\/g, '/').split('/').filter(Boolean);
    const last = parts.length ? parts[parts.length - 1] : '';
    return sanitizeName(last, '');
  } catch {
    return '';
  }
}

function nameFromDisposition(header) {
  if (!header) return '';
  // RFC 5987 优先：filename*=UTF-8''xxx
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(header);
  if (star) return sanitizeName(decodeURIComponent(star[1].trim()), '');
  const plain = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;]+)/i.exec(header);
  if (plain) return sanitizeName((plain[1] || plain[2] || '').trim(), '');
  return '';
}

function refererFromUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return `${u.protocol}//${u.host}/`;
  } catch {
    return '';
  }
}

/**
 * 探测文件名：Range 0-0 请求只为拿响应头（Content-Disposition / Content-Type），
 * 拿到立刻断开。失败不影响下载——退回 URL 推导名，真正的错误留给下载阶段报。
 */
async function probeName(urlStr, referer) {
  try {
    const { res } = await net.openStream(
      urlStr,
      Object.assign({ Referer: referer || undefined }, { Range: 'bytes=0-0' }),
      null
    );
    const h = res.headers || {};
    try { res.destroy(); } catch { /* ignore */ }
    const byDisp = nameFromDisposition(h['content-disposition']);
    const type = String(h['content-type'] || '').split(';')[0].trim().toLowerCase();
    return { name: byDisp, type };
  } catch {
    return { name: '', type: '' };
  }
}

async function deriveName(urlStr, explicitName, referer, single) {
  if (single && explicitName) return sanitizeName(explicitName, 'file');
  let base = nameFromUrl(urlStr);
  // URL 名已有扩展名时不再探测；否则问一次响应头
  const probed = base && path.extname(base) ? { name: '', type: '' } : await probeName(urlStr, referer);
  // Content-Disposition 是源站明确给的文件名，优先于 URL 推导
  if (probed.name) return probed.name;
  if (!base) {
    if (probed.type && EXT_BY_TYPE[probed.type]) base = `file-${Date.now()}.${EXT_BY_TYPE[probed.type]}`;
    return base || `file-${Date.now()}.bin`;
  }
  if (!path.extname(base) && probed.type && EXT_BY_TYPE[probed.type]) base = `${base}.${EXT_BY_TYPE[probed.type]}`;
  return base;
}

function serialize(item) {
  return Object.assign({}, item);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class FileDl {
  constructor() {
    this.items = new Map();   // id -> item（插入顺序即列表顺序）
    this.queue = [];          // 待下载的 item id
    this.signals = new Map(); // id -> { aborted, reqs }（进行中任务的取消句柄）
    this.workers = 0;         // 存活的下载 worker 数
    this.pumping = false;
    this.seq = 0;
    this.onItemListener = null;
    this.onProgressListener = null;
  }

  onItem(fn) { this.onItemListener = fn; }
  onProgress(fn) { this.onProgressListener = fn; }

  emitItem(item) {
    if (this.onItemListener) {
      try { this.onItemListener(serialize(item)); } catch { /* 事件回调不影响下载 */ }
    }
  }

  emitProgress(item) {
    if (this.onProgressListener) {
      try { this.onProgressListener(serialize(item)); } catch { /* ignore */ }
    }
  }

  snapshot() {
    return [...this.items.values()].map(serialize);
  }

  /**
   * 添加一批直链并开始排队下载。返回添加的条目（异步队列在后台跑）。
   */
  start(opts) {
    const {
      urls,
      outDir,
      referer = '',
      filename = '',
      connections = -1,
      force = false
    } = opts || {};

    const list = (Array.isArray(urls) ? urls : [urls])
      .map((u) => String(u || '').trim())
      .filter((u) => /^https?:\/\//i.test(u));
    if (!list.length) throw new Error('没有可下载的直链：每行需要一条 http(s) 文件链接');
    if (!outDir) throw new Error('缺少保存目录');

    const stamp = Date.now().toString(36);
    const added = [];
    for (const url of list) {
      this.seq += 1;
      const item = {
        id: `fdl-${stamp}-${this.seq}`,
        url,
        name: '',
        outDir,
        referer: String(referer || '').trim() || refererFromUrl(url),
        connections: Number.isFinite(Number(connections)) ? Number(connections) : -1,
        force: !!force,
        status: 'probe',        // probe → queued → active → done | skip | fail | cancel
        received: 0,
        total: 0,
        speed: 0,
        percent: 0,
        connectionsUsed: 0,
        resumed: false,
        path: '',
        error: '',
        at: Date.now()
      };
      this.items.set(item.id, item);
      added.push(item);
      this.emitItem(item);
    }

    // 文件名推导可能要发探测请求，异步补齐后再入队
    (async () => {
      for (const item of added) {
        if (item.status !== 'probe') continue; // 等待期间被取消
        item.name = await deriveName(item.url, added.length === 1 ? filename : '', item.referer, added.length === 1);
        item.status = 'queued';
        this.queue.push(item.id);
        this.emitItem(item);
      }
      this.ensurePump();
    })().catch(() => {});

    return { count: added.length, items: added.map(serialize) };
  }

  /**
   * 调度器（单例循环）：队列里有任务就按保存盘实测速度决定并行度并补充 worker，
   * 队列空且没有待推导文件名的任务时退出；新任务到达由 ensurePump 重新拉起。
   * 快盘（≥15 MB/s）最多 3 条任务并行、每条内部再开多连接；
   * 慢盘（U 盘 / exFAT）逐条——多个顺序写交错会退化成随机写，越并行越慢。
   */
  ensurePump() {
    if (this.pumping) return;
    this.pumping = true;
    this.supervisor().catch(() => {}).then(() => { this.pumping = false; });
  }

  async supervisor() {
    for (;;) {
      if (!this.queue.length) {
        const pending = [...this.items.values()].some((it) => it.status === 'probe');
        if (!pending) return;
        await sleep(120);
        continue;
      }
      const first = this.items.get(this.queue[0]);
      const probe = first ? await disk.probe(first.outDir).catch(() => null) : null;
      const mbps = probe && probe.mbps ? probe.mbps : null;
      const want = mbps == null ? 2 : (mbps >= 15 ? 3 : mbps >= 8 ? 2 : 1);
      while (this.workers < want && this.queue.length) {
        this.workers += 1;
        this.workerLoop().catch(() => {}).then(() => { this.workers -= 1; });
      }
      await sleep(120);
    }
  }

  async workerLoop() {
    for (;;) {
      const id = this.queue.shift();
      if (!id) return;
      const item = this.items.get(id);
      if (!item || item.status !== 'queued') continue;
      await this.runOne(item);
    }
  }

  async runOne(item) {
    const signal = { aborted: false, reqs: new Set() };
    this.signals.set(item.id, signal);
    item.status = 'active';
    item.error = '';
    this.emitItem(item);

    const onProgress = (p) => {
      item.received = p.received;
      item.total = p.total;
      item.speed = p.speed;
      item.percent = p.percent == null ? 0 : p.percent;
      item.connectionsUsed = p.connections || 0;
      this.emitProgress(item);
    };

    try {
      const finalPath = path.join(item.outDir, item.name);

      // 已存在跳过：不覆盖用户已有文件；存在断点的场景 finalPath 不会存在
      let exists = false;
      let existSize = 0;
      try {
        const st = fs.statSync(finalPath);
        exists = st.isFile();
        existSize = st.size;
      } catch { /* 不存在 */ }
      if (exists && !item.force) {
        item.status = 'skip';
        item.error = '目标文件已存在，已跳过（勾选「覆盖已存在」可重新下载）';
        item.total = existSize;
        item.received = existSize;
        item.percent = 100;
        item.path = finalPath;
        this.emitItem(item);
        return;
      }

      try {
        await fsp.mkdir(item.outDir, { recursive: true });
      } catch (err) {
        throw Object.assign(new Error(disk.friendlyFsError(err, item.outDir)), { fatal: true });
      }

      // 先走多连接分片内核；不支持 Range / 文件过小 / 探测失败时回退单流
      let result = null;
      try {
        result = await accelerator.download({
          url: item.url,
          outDir: item.outDir,
          filename: item.name,
          signal,
          onProgress,
          minBytes: 1024,
          connections: item.connections,
          referer: item.referer,
          unique: false
        });
      } catch (err) {
        throw err; // 取消 / 致命错误直接向上，不让单流兜底重跑一遍
      }

      if (!result) {
        result = await downloader.downloadAsset({
          url: item.url,
          outDir: item.outDir,
          filename: item.name,
          signal,
          onProgress,
          minBytes: 1024,
          unique: false,
          referer: item.referer
        });
      }

      item.status = 'done';
      item.path = result.path;
      item.total = result.bytes;
      item.received = result.bytes;
      item.percent = 100;
      item.speed = 0;
      item.connectionsUsed = result.connections || 0;
      item.resumed = !!result.resumed;
      this.emitItem(item);
    } catch (err) {
      const cancelled = signal.aborted || (err && err.code === 'CANCELLED');
      if (cancelled) {
        item.status = 'cancel';
        item.error = '已取消 · 断点已保留，重新添加同一链接即可续传';
      } else {
        item.status = 'fail';
        item.error = err && err.message ? err.message : String(err);
      }
      this.emitItem(item);
    } finally {
      this.signals.delete(item.id);
    }
  }

  cancel(id) {
    const item = this.items.get(String(id || ''));
    if (!item) return false;
    if (item.status === 'probe') {
      item.status = 'cancel';
      item.error = '已取消';
      this.emitItem(item);
      return true;
    }
    if (item.status === 'queued') {
      item.status = 'cancel';
      item.error = '已取消';
      this.queue = this.queue.filter((x) => x !== item.id);
      this.emitItem(item);
      return true;
    }
    const signal = this.signals.get(item.id);
    if (signal) {
      signal.aborted = true;
      if (signal.reqs) {
        signal.reqs.forEach((req) => {
          try { req.destroy(); } catch { /* ignore */ }
        });
      }
      return true;
    }
    return false;
  }

  cancelAll() {
    for (const id of [...this.queue]) {
      const item = this.items.get(id);
      if (item && (item.status === 'queued' || item.status === 'probe')) {
        item.status = 'cancel';
        item.error = '已取消';
        this.emitItem(item);
      }
    }
    this.queue = [];
    for (const signal of this.signals.values()) {
      signal.aborted = true;
      if (signal.reqs) {
        signal.reqs.forEach((req) => {
          try { req.destroy(); } catch { /* ignore */ }
        });
      }
    }
  }
}

module.exports = { FileDl, nameFromUrl, nameFromDisposition, refererFromUrl, sanitizeName };
