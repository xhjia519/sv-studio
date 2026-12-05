'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');

const accelerator = require('./accelerator');
const disk = require('./disk');
const net = require('./net');

let API = 'http://127.0.0.1:8080/api/sv.php';
const UA = net.UA;

const PLATFORMS = [
  { key: 'channels', label: '视频号', test: /weixin\.qq\.com\/sph|channels\.weixin\.qq\.com/i },
  { key: 'douyin', label: '抖音', test: /douyin|iesdouyin/i },
  { key: 'kuaishou', label: '快手', test: /kuaishou|chenzhongtech/i },
  { key: 'xiaohongshu', label: '小红书', test: /xiaohongshu|xhslink|rednote/i },
  { key: 'bilibili', label: '哔哩哔哩', test: /bilibili|b23\.tv|bili2233/i },
  { key: 'weibo', label: '微博', test: /weibo/i },
  { key: 'toutiao', label: '头条', test: /toutiao/i },
  { key: 'pipixia', label: '皮皮虾', test: /pipix|ippzone/i },
  { key: 'zuiyou', label: '最右', test: /izuiyou/i }
];

function extractUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s"'<>]+/i);
  return m ? m[0].replace(/['"，。；,.;]+$/, '') : null;
}

function detectPlatform(text) {
  const hit = PLATFORMS.find((p) => p.test.test(String(text || '')));
  return hit ? hit.label : '未知平台';
}

function refererFor(url) {
  if (/finder\.video|channels\.weixin|weixin\.qq\.com/i.test(url)) return 'https://channels.weixin.qq.com/';
  if (/bilivideo|hdslb|bilibili/i.test(url)) return 'https://www.bilibili.com/';
  if (/douyin|douyinvod|douyinpic|zjcdn/i.test(url)) return 'https://www.douyin.com/';
  if (/xhscdn|xiaohongshu/i.test(url)) return 'https://www.xiaohongshu.com/';
  if (/kuaishou/i.test(url)) return 'https://www.kuaishou.com/';
  if (/weibo/i.test(url)) return 'https://weibo.com/';
  return 'https://www.bilibili.com/';
}

function bufferedRequest(urlStr, { headers = {}, timeout = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { headers: Object.assign({ 'User-Agent': UA }, headers) }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks)
      }));
    });
    req.setTimeout(timeout, () => req.destroy(new Error('TIMEOUT')));
    req.on('error', reject);
  });
}

// ---------------- 微信视频号（v1.13 新增） ----------------
// 视频号的视频数据在微信生态内，走不了 sv.php 的公开平台接口；
// 采用社区免费解析接口（api.bugpk.com）：主线路 wxsph + 聚合线路 short_videos 兑底，
// 支持公开分享链接（weixin.qq.com/sph/…）与官方预览链接（channels.weixin.qq.com/finder-preview/…），
// 返回带时效签名的腾讯 CDN 直链（实测无需特殊 Referer、HTTP 206 支持 Range，直接复用加速内核）。
// 接口为第三方服务，可用性 / 限流不受本软件控制；仅处理公开分享内容，官方提示仅限本人创作或已授权视频。
const CHANNELS_RE = /weixin\.qq\.com\/sph\/|channels\.weixin\.qq\.com\/finder-preview\//i;
const CHANNELS_API = 'https://api.bugpk.com/api/';
const CHANNELS_ENDPOINTS = ['wxsph', 'short_videos'];

function isChannelsUrl(urlStr) {
  return CHANNELS_RE.test(String(urlStr || ''));
}

function pickChannelsSource(data) {
  const sources = [];
  const add = (u, item) => {
    if (typeof u !== 'string' || !/^https:\/\//i.test(u)) return;
    if (sources.some((s) => s.url === u)) return;
    const codec = String((item && item.codec) || '').toLowerCase();
    sources.push({ url: u, codec, quality: String((item && item.quality) || '') });
  };
  const backups = Array.isArray(data.video_backup) ? data.video_backup : [];
  backups.forEach((item) => add(item && typeof item === 'object' ? item.url : item, item));
  add(data.url || data.play_url || data.main_url || data.download_url || data.video_url, { codec: 'h264', quality: data.quality });
  const rank = (c) => (c === 'h264' ? 0 : (c === 'h265' ? 2 : 1));
  sources.sort((a, b) => rank(a.codec) - rank(b.codec));
  return sources;
}

async function parseChannels(text) {
  const url = extractUrl(text);
  if (!url || !isChannelsUrl(url)) {
    throw new Error('没有识别到有效的视频号链接（需要 weixin.qq.com/sph/… 分享链接或官方预览链接）');
  }
  const errors = [];
  for (let i = 0; i < CHANNELS_ENDPOINTS.length; i += 1) {
    const endpoint = CHANNELS_ENDPOINTS[i];
    try {
      const res = await bufferedRequest(`${CHANNELS_API}${endpoint}?url=${encodeURIComponent(url)}`, { timeout: 35000 });
      let json;
      try {
        json = JSON.parse(res.body.toString('utf8'));
      } catch {
        throw new Error(`接口返回格式异常（HTTP ${res.status}）`);
      }
      const code = String(json.code === undefined || json.code === null ? '200' : json.code);
      if (code !== '0' && code !== '200') {
        throw new Error(String(json.msg || json.message || `接口返回代码 ${code}`));
      }
      const root = json.data && typeof json.data === 'object' ? json.data : json;
      const data = root.data && typeof root.data === 'object' ? root.data : root;
      const sources = pickChannelsSource(data);
      if (!sources.length) throw new Error('接口返回成功，但没有可用的视频地址');
      const author = data.author && typeof data.author === 'object' ? data.author : {};
      return {
        platform: '视频号',
        sourceUrl: url,
        type: 'video',
        title: String(data.title || data.desc || '视频号视频').slice(0, 500),
        cover: String(data.cover || data.pic || data.poster || ''),
        description: '',
        user: String(author.name || author.nickname || data.author || ''),
        avatar: String(author.avatar || author.headImgUrl || ''),
        url: sources[0].url,
        videos: [],
        totalVideos: 0,
        images: [],
        livePhotos: []
      };
    } catch (err) {
      errors.push(`${endpoint === 'wxsph' ? '专用线路' : '聚合线路'}：${err.message || '连接失败'}`);
    }
  }
  throw new Error([...new Set(errors)].join('；'));
}

function normalizeQualities(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const url = String(item.url || '');
    if (!/^https?:\/\//i.test(url)) continue;
    const key = String(item.key || '').trim() || `q${out.length + 1}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      label: String(item.label || key).slice(0, 16) || key,
      height: Number(item.height) || 0,
      bitrate: Number(item.bitrate) || 0,
      size: Number(item.size) || 0,
      estimated: item.estimated !== false,
      url
    });
  }
  return out;
}

// 按选定档位取直链：档位缺省 / 旧版解析服务没给 qualities / 该视频只有一档时回退主直链
function pickQuality(media, key) {
  const list = media && Array.isArray(media.qualities) ? media.qualities : [];
  const want = String(key || '').trim();
  if (!want || !list.length) return { url: (media && media.url) || '', item: null };
  const hit = list.find((q) => q.key === want);
  return { url: (hit && hit.url) || (media && media.url) || '', item: hit || null };
}

async function parseShare(text) {
  const url = extractUrl(text);
  if (!url) {
    throw new Error('没有识别到有效链接，请粘贴完整分享文案或链接');
  }

  // 视频号链接走独立解析线路（sv.php 不支持微信生态）
  if (isChannelsUrl(url)) {
    return parseChannels(text);
  }

  let res;
  try {
    res = await bufferedRequest(`${API}?url=${encodeURIComponent(url)}`, { timeout: 60000 });
  } catch (err) {
    throw new Error('解析服务未响应：请确认 nginx / PHP 池已启动（可在「服务看护」一键启动）');
  }

  let json;
  try {
    json = JSON.parse(res.body.toString('utf8'));
  } catch {
    throw new Error(`解析接口返回格式异常（HTTP ${res.status}）`);
  }

  if (json.code !== 200) {
    throw new Error(json.msg || `解析失败（code ${json.code}）`);
  }

  const data = json.data || {};
  return {
    platform: detectPlatform(url),
    sourceUrl: url,
    type: data.type || 'video',
    title: data.title || '',
    cover: data.cover || '',
    description: data.description || '',
    user: data.user && data.user.name ? data.user.name : '',
    avatar: data.user && data.user.avatar ? data.user.avatar : '',
    url: data.url || '',
    videos: Array.isArray(data.videos) ? data.videos : [],
    totalVideos: data.totalVideos || (Array.isArray(data.videos) ? data.videos.length : 0),
    images: Array.isArray(data.images)
      ? data.images.filter((u) => /^https?:\/\//i.test(String(u || '')))
      : [],
    livePhotos: Array.isArray(data.live_photo)
      ? data.live_photo
        .filter((p) => p && typeof p === 'object' && /^https?:\/\//i.test(String(p.image || '')))
        .map((p) => ({ image: p.image, video: /^https?:\/\//i.test(String(p.video || '')) ? p.video : '' }))
      : [],
    // v1.14：抖音等平台会返回多档码流（原画 + 1080p/720p/540p），
    // 由用户选定档位再下，避免 3 分钟视频一上来就下几十 MB 的原画
    qualities: normalizeQualities(data.qualities),
    sizeLabel: String(data.size_label || '')
  };
}

const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'bmp', 'avif'];
const VIDEO_EXT = ['mp4', 'm4v', 'mov', 'webm', 'flv'];

function baseSafeName(name, fallback, maxLen = 80) {
  let s = String(name || fallback || 'file')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^_+|_+$/g, '');
  if (!s) s = fallback || 'file';
  if (s.length > maxLen) {
    // 截断时必须保留尾部序号（如 _01 / _实况02_照片），否则同标题的多张图片会重名互相覆盖
    const tail = (s.match(/(_[^_]{1,12})+$/) || [''])[0];
    s = tail && tail.length < maxLen / 2
      ? s.slice(0, maxLen - tail.length) + tail
      : s.slice(0, maxLen);
    s = s.replace(/^_+|_+$/g, '');
  }
  return s;
}

function safeName(name) {
  const s = baseSafeName(name, 'video');
  if (!/\.(mp4|m4s|flv|mov|webm)$/i.test(s)) return `${s}.mp4`;
  return s;
}

function extFromUrl(urlStr) {
  try {
    const pathname = new URL(urlStr).pathname || '';
    const m = pathname.match(/\.([a-zA-Z0-9]{2,5})$/);
    if (!m) return '';
    const ext = m[1].toLowerCase();
    if (IMAGE_EXT.includes(ext)) return ext === 'jpeg' ? 'jpg' : ext;
    if (VIDEO_EXT.includes(ext)) return ext;
  } catch {
    /* 非法 URL 交给上层报错 */
  }
  return '';
}

function mediaKindOf(urlStr, hint) {
  if (hint === 'image' || hint === 'video') return hint;
  return VIDEO_EXT.includes(extFromUrl(urlStr)) ? 'video' : 'image';
}

function buildMediaName(name, urlStr, kind) {
  const base = baseSafeName(name, kind === 'video' ? 'video' : 'image', 140);
  const ext = extFromUrl(urlStr) || (kind === 'video' ? 'mp4' : 'jpg');
  if (new RegExp(`\\.${ext}$`, 'i').test(base)) return base;
  return `${base}.${ext}`;
}

function openStream(urlStr, headers, signal, redirectsLeft = 6) {
  return net.openStream(urlStr, headers, signal, redirectsLeft);
}

function uniquePath(filePath) {
  if (!fs.existsSync(filePath)) return filePath;
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext);
  for (let i = 2; i < 1000; i++) {
    const candidate = path.join(dir, `${base} (${i})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return filePath;
}

const STALL_MS = 20000;

async function downloadAsset({ url, outDir, filename, signal, onProgress, minBytes = 10 * 1024, unique = false, hint = '', referer = '' }) {
  if (!url) throw new Error('缺少媒体直链');
  if (!/^https?:\/\//i.test(url)) throw new Error('媒体直链格式不正确');

  const dir = outDir || 'D:\\Downloads';
  try {
    await fsp.mkdir(dir, { recursive: true });
  } catch (err) {
    throw new Error(disk.friendlyFsError(err, dir));
  }

  let finalPath = path.join(dir, filename);
  if (unique) finalPath = uniquePath(finalPath);
  const tmpPath = path.join(dir, `.${filename}.${Date.now()}.part`);

  let res;
  let req;
  try {
    ({ res, req } = await openStream(url, { Referer: referer || refererFor(url), Accept: '*/*' }, signal));
  } catch (err) {
    throw new Error(err && err.message ? err.message : '连接源站失败');
  }
  if (res.statusCode !== 200 && res.statusCode !== 206) {
    res.resume();
    throw new Error(`下载失败：HTTP ${res.statusCode}（直链可能已过期，重新解析即可）`);
  }

  const total = Number(res.headers['content-length'] || 0);
  let received = 0;
  let lastTick = 0;
  const startedAt = Date.now();
  const samples = [];

  // 单流也用顺序追加写入，避免慢盘上的随机写开销
  const ws = fs.createWriteStream(tmpPath, { flags: 'w', highWaterMark: 1024 * 1024 });

  await new Promise((resolve, reject) => {
    let settled = false;
    let stallTimer = null;

    const clearStall = () => { if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; } };
    const armStall = () => {
      clearStall();
      stallTimer = setTimeout(() => fail(new Error(`连接停滞超过 ${STALL_MS / 1000} 秒`)), STALL_MS);
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearStall();
      try { res.destroy(); } catch { /* ignore */ }
      try { req.destroy(); } catch { /* ignore */ }
      try { ws.destroy(); } catch { /* ignore */ }
      try { fs.unlinkSync(tmpPath); } catch { /* 临时文件可能不存在 */ }
      reject(err);
    };

    armStall();

    res.on('data', (chunk) => {
      if (settled) return;
      if (signal && signal.aborted) {
        fail(Object.assign(new Error('已取消'), { code: 'CANCELLED' }));
        return;
      }
      received += chunk.length;
      armStall();
      const now = Date.now();
      if (onProgress && now - lastTick > 180) {
        lastTick = now;
        samples.push({ t: now, b: received });
        while (samples.length > 2 && now - samples[0].t > 2500) samples.shift();
        const first = samples[0];
        const span = (now - first.t) / 1000;
        onProgress({
          received,
          total,
          speed: samples.length > 1 && span > 0.2 ? Math.max(0, (received - first.b) / span) : 0,
          percent: total ? Math.min(100, (received / total) * 100) : null,
          connections: 1,
          hint
        });
      }
    });

    res.on('aborted', () => fail(new Error('连接被中断')));
    res.on('error', fail);
    ws.on('error', (err) => fail(new Error(disk.friendlyFsError(err, dir))));
    res.pipe(ws);

    ws.on('finish', () => {
      if (settled) return;
      settled = true;
      clearStall();
      if (received < minBytes) {
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
        reject(new Error(`文件仅 ${received} 字节，可能是错误响应而非媒体文件`));
        return;
      }
      try {
        if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
        fs.renameSync(tmpPath, finalPath);
      } catch (err) {
        reject(new Error(disk.friendlyFsError(err, dir)));
        return;
      }
      if (onProgress) {
        onProgress({
          received,
          total: total || received,
          speed: received / Math.max(0.3, (Date.now() - startedAt) / 1000),
          percent: 100,
          connections: 1,
          hint
        });
      }
      resolve();
    });
  });

  return { path: finalPath, bytes: received, connections: 1 };
}

// 断线重连：长视频下到一半才过期/被掐是常态（CDN 直链带时效签名、连接被中间设备断开）。
// 这里把「重新解析 → 拿新直链 → 从 .part 已完成的前缀接着下」做成重试循环：
// 只有网络类错误才重试；磁盘错误（ENOSPC/EBUSY/盘掉线）换链接没用，直接抛。
const REFRESH_MAX = 3;

function isRetryableError(err) {
  if (!err) return false;
  if (err.code === 'CANCELLED' || err.code === 'DISK') return false;
  const msg = String(err.message || '');
  if (/ENOSPC|EBUSY|EIO|EACCES|EROFS|磁盘可能已断开|保存盘/.test(msg)) return false;
  return true;
}

async function attemptDownload({ url, outDir, filename, signal, onProgress, connections }) {
  if (connections !== 0) {
    const fast = await accelerator.download({
      url,
      outDir,
      filename,
      signal,
      onProgress,
      minBytes: 10 * 1024,
      connections,
      referer: refererFor(url)
    });
    if (fast) return fast;
  }
  return downloadAsset({
    url,
    outDir,
    filename,
    signal,
    onProgress,
    minBytes: 10 * 1024,
    referer: refererFor(url)
  });
}

/**
 * 下载单个视频，掉线时自动重新解析续传。
 * opts.resolveUrl({ attempt, error }) → 新的直链（由调用方拿原始分享链接重新解析）
 * opts.onNotice(text) → 把「正在重连」这类状态透给界面
 */
async function downloadFile(opts) {
  const filename = safeName(opts.filename);
  const connections = opts.connections == null ? -1 : Number(opts.connections);
  const resolveUrl = typeof opts.resolveUrl === 'function' ? opts.resolveUrl : null;
  const maxRefresh = Number.isFinite(Number(opts.maxRefresh)) ? Number(opts.maxRefresh) : REFRESH_MAX;
  const base = { outDir: opts.outDir, filename, signal: opts.signal, onProgress: opts.onProgress, connections };

  let url = opts.url;
  let refreshed = 0;

  for (;;) {
    try {
      const res = await attemptDownload(Object.assign({}, base, { url }));
      return Object.assign({}, res, { refreshed });
    } catch (err) {
      if (!resolveUrl || !isRetryableError(err) || refreshed >= maxRefresh) throw err;
      refreshed += 1;
      const reason = String(err.message || '连接中断').replace(/^下载失败：/, '');
      if (opts.onNotice) opts.onNotice(`连接中断（${reason}）· 正在重新解析第 ${refreshed}/${maxRefresh} 次…`);
      let next = null;
      try {
        next = await resolveUrl({ attempt: refreshed, error: err, url });
      } catch (e) {
        throw Object.assign(
          new Error(`连接中断后重新解析失败：${e && e.message ? e.message : e}`),
          { code: err.code }
        );
      }
      if (!next || !/^https?:\/\//i.test(String(next))) throw err;
      url = next;
    }
  }
}

async function downloadMedia({ url, outDir, filename, kind, signal, onProgress, connections }) {
  const k = mediaKindOf(url, kind);
  const name = buildMediaName(filename, url, k);
  const minBytes = k === 'video' ? 8 * 1024 : 1024;
  const conn = connections == null ? -1 : Number(connections);

  // 图片体积小，分片探测反而是额外开销；视频走分片加速
  if (k === 'video' && conn !== 0) {
    const fast = await accelerator.download({
      url,
      outDir,
      filename: name,
      signal,
      onProgress,
      minBytes,
      connections: conn,
      referer: refererFor(url),
      unique: true
    });
    if (fast) return fast;
  }

  return downloadAsset({ url, outDir, filename: name, signal, onProgress, unique: true, minBytes });
}

function asciiName(name) {
  return String(name || 'media')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\\r\n]/g, '_') || 'media';
}

// 供局域网服务使用：把远端媒体流式转发给手机浏览器（补 Referer、透传 Range、按附件下载）
function proxyMedia({ url, kind, range, inline, filename, res }) {
  return new Promise((resolve) => {
    if (!/^https?:\/\//i.test(String(url || ''))) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('媒体直链格式不正确');
      return resolve();
    }

    const k = mediaKindOf(url, kind);
    let name = filename ? buildMediaName(filename, url, k) : '';
    if (!name) {
      try { name = path.basename(new URL(url).pathname) || ''; } catch { name = ''; }
      if (!name) name = k === 'video' ? 'video.mp4' : 'image.jpg';
    }

    const headers = { Referer: refererFor(url), Accept: '*/*' };
    if (range) headers.Range = range;

    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const upstream = mod.get(u, { headers: Object.assign({ 'User-Agent': UA }, headers) }, (src) => {
      src.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
      if (src.statusCode >= 400) {
        src.resume();
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`源站返回 HTTP ${src.statusCode}，直链可能已过期，请重新解析`);
        return resolve();
      }
      const head = {
        'Content-Type': src.headers['content-type'] || (k === 'video' ? 'video/mp4' : 'image/jpeg'),
        'Cache-Control': 'no-store',
        'Accept-Ranges': src.headers['accept-ranges'] || 'bytes'
      };
      if (src.headers['content-length']) head['Content-Length'] = src.headers['content-length'];
      if (src.headers['content-range']) head['Content-Range'] = src.headers['content-range'];
      if (!inline) {
        head['Content-Disposition'] =
          `attachment; filename="${asciiName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`;
      }
      res.writeHead(src.statusCode === 206 ? 206 : 200, head);
      src.pipe(res);
      res.on('close', () => {
        src.destroy();
        upstream.destroy();
        resolve();
      });
    });
    upstream.setTimeout(45000, () => upstream.destroy(new Error('连接超时')));
    upstream.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`拉取媒体失败：${err.message}`);
      } else {
        res.destroy();
      }
      resolve();
    });
  });
}

function setApiBase(base) {
  if (base && /^https?:\/\//i.test(base)) API = base;
}

module.exports = {
  extractUrl,
  detectPlatform,
  parseShare,
  pickQuality,
  normalizeQualities,
  downloadFile,
  downloadMedia,
  downloadAsset,
  proxyMedia,
  refererFor,
  setApiBase,
  getApiBase: () => API
};
