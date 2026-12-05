'use strict';

/**
 * B 站弹幕与评论。
 * 和抖音不同，B 站这几个接口不强制签名：只要带上正常 Chrome UA 与 Referer
 * 就能直连，不必开隐藏窗口借 Cookie。所以这里走 Node 原生请求，冷启动也快。
 *
 * 用到三条：
 *   x/web-interface/view  链接 → aid / cid / 标题封面
 *   x/v2/reply            评论分页（sort=1 按热度，字段里有 like）
 *   comment.bilibili.com  弹幕 XML（无点赞，按出现次数当"热门"）
 */

const https = require('https');
const http = require('http');
const zlib = require('zlib');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';
const REFERER = 'https://www.bilibili.com/';
const TIMEOUT = 15000;

// 未登录（没有 SESSDATA）时 B 站只放前 3 条热门评论，弹幕不受影响。
// 这里自动取一对 buvid 提高稳定性，SESSDATA 由调用方按需注入。
const jar = { buvid3: '', buvid4: '', sessdata: '' };

function cookieHeader() {
  const parts = [];
  if (jar.buvid3) parts.push('buvid3=' + jar.buvid3);
  if (jar.buvid4) parts.push('buvid4=' + jar.buvid4);
  if (jar.sessdata) parts.push('SESSDATA=' + jar.sessdata);
  return parts.join('; ');
}

function setCookie(sessdata) {
  jar.sessdata = String(sessdata || '').trim();
}

async function ensureBuvid() {
  if (jar.buvid3) return;
  try {
    const r = await request('https://api.bilibili.com/x/frontend/finger/spi', { noCookie: true });
    const j = JSON.parse(r.body);
    jar.buvid3 = (j.data && j.data.b_3) || '';
    jar.buvid4 = (j.data && j.data.b_4) || '';
  } catch { /* 拿不到就算了，不影响公开接口 */ }
}

const DECODERS = {
  gzip: [zlib.gunzipSync],
  deflate: [zlib.inflateSync, zlib.brotliDecompressSync, zlib.inflateRawSync],
  br: [zlib.brotliDecompressSync]
};

function decode(buf, enc) {
  const first = DECODERS[enc] || [];
  const rest = [zlib.brotliDecompressSync, zlib.gunzipSync, zlib.inflateSync, zlib.inflateRawSync];
  for (const fn of first.concat(rest)) {
    try {
      return fn(buf);
    } catch { /* 换下一种 */ }
  }
  return buf;
}

function request(url, opts = {}) {
  const { binary = false, timeout = TIMEOUT, follow = true, raw = false, noCookie = false } = opts;
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      reject(new Error('链接格式不正确'));
      return;
    }
    const mod = u.protocol === 'http:' ? http : https;
    const headers = {
      'User-Agent': UA,
      Referer: REFERER,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      // 弹幕 XML 走 identity：服务器会把 gzip 头贴错，解压直接报 header check
      'Accept-Encoding': binary ? 'identity' : 'gzip, deflate, br'
    };
    if (!noCookie) {
      const ck = cookieHeader();
      if (ck) headers.Cookie = ck;
    }
    const req = mod.get(u, { headers, timeout }, (res) => {
      // 短链跳转：只取 Location，不跟到最后
      if (!follow && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        resolve({ status: res.statusCode, location: new URL(res.headers.location, url).toString() });
        return;
      }
      if (raw) {
        res.resume();
        resolve({ status: res.statusCode, headers: res.headers });
        return;
      }
      const enc = res.headers['content-encoding'];
      if (binary) {
        // 弹幕服务器常把 content-encoding 贴错（标 deflate 实际是 brotli），
        // 所以按声明顺序试一圈，全都解不开才当明文用。
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: decode(Buffer.concat(chunks), enc) }));
        res.on('error', reject);
        return;
      }
      let stream = res;
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());

      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, body: binary ? buf : buf.toString('utf8') });
      });
      stream.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

/** 从任意文本里认出 BV 号 / av 号 / b23.tv 短链 */
function idFromText(text) {
  const s = String(text || '');
  const bv = s.match(/BV[0-9A-Za-z]{10}/);
  if (bv) return { bvid: bv[0] };
  const av = s.match(/(?:^|[^0-9a-zA-Z])av(\d{1,12})/i);
  if (av) return { aid: Number(av[1]) };
  const short = s.match(/https?:\/\/b23\.tv\/[0-9A-Za-z]+/);
  if (short) return { short: short[0] };
  return null;
}

async function resolveShort(url, hops = 5) {
  let cur = url;
  for (let i = 0; i < hops; i++) {
    const r = await request(cur, { follow: false });
    if (!r.location) break;
    cur = r.location;
    if (/bilibili\.com\/video\//.test(cur)) break;
  }
  return cur;
}

async function info({ bvid, aid }) {
  const q = bvid ? `bvid=${encodeURIComponent(bvid)}` : `aid=${aid}`;
  const r = await request(`https://api.bilibili.com/x/web-interface/view?${q}`);
  let j;
  try {
    j = JSON.parse(r.body);
  } catch {
    throw new Error('B站视频接口没有返回 JSON');
  }
  if (j.code !== 0) throw new Error('B站视频接口：' + (j.message || 'code ' + j.code));
  const d = j.data || {};
  return {
    bvid: d.bvid,
    aid: d.aid,
    cid: d.cid,
    title: d.title || '',
    cover: d.pic || '',
    owner: (d.owner && d.owner.name) || '',
    pubdate: d.pubdate || 0,
    duration: d.duration || 0,
    view: (d.stat && d.stat.view) || 0,
    danmakuTotal: (d.stat && d.stat.danmaku) || 0,
    replyTotal: (d.stat && d.stat.reply) || 0
  };
}

async function commentPage(aid, pn) {
  const url = `https://api.bilibili.com/x/v2/reply?type=1&oid=${aid}&sort=1&ps=20&pn=${pn}`;
  const r = await request(url);
  let j;
  try {
    j = JSON.parse(r.body);
  } catch {
    throw new Error('B站评论接口没有返回 JSON（可能被风控，稍后重试）');
  }
  if (j.code !== 0) {
    if (j.code === -404) return { total: 0, list: [] };
    throw new Error('B站评论接口：' + (j.message || 'code ' + j.code));
  }
  return {
    total: (j.data && j.data.page && j.data.page.count) || 0,
    list: (j.data && j.data.replies) || []
  };
}

function mapComment(c) {
  const m = c.member || {};
  return {
    id: String(c.rpid || ''),
    nick: m.uname || '',
    text: (c.content && c.content.message) || '',
    digg: c.like || 0,
    replies: c.rcount || 0,
    time: (c.ctime || 0) * 1000,
    uid: String(m.mid || ''),
    ip: (c.reply_control && c.reply_control.location) || '',
    hot: false,
    reply: (c.replies || []).slice(0, 3).map((x) => ({
      nick: (x.member && x.member.uname) || '',
      text: (x.content && x.content.message) || '',
      digg: x.like || 0
    }))
  };
}

/**
 * 拉评论并按点赞降序取前 N 条
 * @param {{aid:number, maxPages?:number, limit?:number, withReply?:boolean}} opts
 */
async function comments({ aid, maxPages = 5, limit = 30, withReply = true }) {
  await ensureBuvid();
  const seen = new Map();
  let total = 0;
  let pages = 0;
  for (let pn = 1; pn <= maxPages; pn++) {
    const page = await commentPage(aid, pn);
    total = page.total || total;
    pages++;
    if (!page.list.length) break;
    for (const c of page.list) if (!seen.has(c.rpid)) seen.set(c.rpid, c);
    if (page.list.length < 20) break;
  }
  const all = [...seen.values()].map((c) => {
    const item = mapComment(c);
    if (!withReply) item.reply = [];
    return item;
  });
  all.sort((a, b) => b.digg - a.digg || b.time - a.time);
  // 未登录时官方只放前 3 条热门，标出来让界面说清楚，而不是假装抓到了全部
  const limited = !jar.sessdata && total > all.length && all.length <= 3;
  return { total, pages, scanned: all.length, limited, list: all.slice(0, limit) };
}

const DM_RE = /<d p="([^"]*)">([\s\S]*?)<\/d>/g;

/**
 * 弹幕 XML 解析。p 属性：时间(秒),模式,字号,颜色,时间戳,池,用户hash,行号,权重
 * 模式 1/2/3=滚动 4=底部 5=顶部
 */
async function danmaku({ cid, limit = 500 }) {
  const r = await request(`https://comment.bilibili.com/${cid}.xml`, { binary: true });
  const xml = (r.body || Buffer.alloc(0)).toString('utf8');
  if (!xml.includes('<d p=')) return { total: 0, list: [] };

  const stat = new Map();
  const list = [];
  let m;
  DM_RE.lastIndex = 0;
  while ((m = DM_RE.exec(xml))) {
    const p = m[1].split(',');
    const text = m[2].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
    if (!text) continue;
    const item = {
      t: Number(p[0]) || 0,
      mode: Number(p[1]) || 1,
      size: Number(p[2]) || 25,
      color: Number(p[3]) || 16777215,
      time: (Number(p[4]) || 0) * 1000,
      text
    };
    list.push(item);
    stat.set(text, (stat.get(text) || 0) + 1);
  }
  for (const item of list) item.count = stat.get(item.text) || 1;
  // B 站会在 0 秒注入一批「顶部/底部」反诈提示弹幕，不是视频内容，过滤掉
  const isProtect = (d) => d.t === 0 && (d.mode === 4 || d.mode === 5);
  const real = list.filter((d) => !isProtect(d));
  real.sort((a, b) => a.t - b.t);
  return { total: real.length, list: real.slice(0, limit) };
}

/**
 * 一步到位：链接 → 视频信息 + 评论 + 弹幕
 * @param {{text:string, limit?:number, maxPages?:number, danmakuLimit?:number, withReply?:boolean}} payload
 */
async function fetchAll(payload = {}) {
  const started = Date.now();
  const limit = Math.min(Math.max(Number(payload.limit) || 30, 1), 100);
  const maxPages = Math.min(Math.max(Number(payload.maxPages) || 5, 1), 20);
  const danmakuLimit = Math.min(Math.max(Number(payload.danmakuLimit) || 500, 1), 2000);

  const id = idFromText(payload.text);
  if (!id) throw new Error('没在文本里认出 B 站视频（BV 号、av 号或 b23.tv 短链）');

  let target = id;
  if (id.short) {
    const final = await resolveShort(id.short);
    const resolved = idFromText(final);
    if (!resolved || !resolved.bvid) throw new Error('短链跳转后没找到 BV 号');
    target = resolved;
  }

  const video = await info(target);
  const [cmt, dm] = await Promise.all([
    comments({ aid: video.aid, maxPages, limit, withReply: payload.withReply !== false }).catch((e) => ({ error: e.message, total: 0, scanned: 0, pages: 0, list: [] })),
    danmaku({ cid: video.cid, limit: danmakuLimit }).catch((e) => ({ error: e.message, total: 0, list: [] }))
  ]);

  return {
    platform: 'bilibili',
    video,
    commentTotal: cmt.total,
    scanned: cmt.scanned,
    pages: cmt.pages,
    limited: !!cmt.limited,
    comments: cmt.list,
    commentError: cmt.error || '',
    danmakuTotal: dm.total,
    danmaku: dm.list,
    danmakuError: dm.error || '',
    ms: Date.now() - started
  };
}

module.exports = { fetchAll, info, comments, danmaku, idFromText, resolveShort, setCookie };
