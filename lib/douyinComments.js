'use strict';

/**
 * 抖音热评：官方 web 评论接口要求带 ttwid 等 Cookie，Node 侧裸请求拿不到，
 * 所以借一个常驻隐藏窗口（加载 douyin.com 首页）在页面上下文里发请求——
 * 免签名、免登录，分页拉取后按点赞数排序，取前 N 条当「相对高赞热评」。
 */

const https = require('https');
const http = require('http');
const { BrowserWindow } = require('electron');
const downloader = require('./downloader');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';
const HOME = 'https://www.douyin.com/';
const IDLE_CLOSE = 5 * 60 * 1000;

const DEBUG = () => !!process.env.XMAX_COMMENTS_DEBUG;
const log = (...a) => { if (DEBUG()) console.log('[cmt]', ...a); };

let win = null;
let warming = null;
let idleTimer = null;

function idFromUrl(url) {
  const text = String(url || '');
  const m = text.match(/(?:video|note|share\/video|share\/note)\/(\d{15,20})/)
    || text.match(/[?&](?:modal_id|aweme_id|item_id)=(\d{15,20})/);
  return m ? m[1] : null;
}

/** 跟随短链重定向，返回最终地址 */
function follow(url, hops = 6) {
  return new Promise((resolve, reject) => {
    const step = (target, left) => {
      let u;
      try {
        u = new URL(target);
      } catch (e) {
        reject(new Error('链接格式不正确'));
        return;
      }
      const mod = u.protocol === 'http:' ? http : https;
      const req = mod.get(u, { headers: { 'User-Agent': UA, Accept: 'text/html' } }, (res) => {
        res.resume();
        const loc = res.headers.location;
        if (res.statusCode >= 300 && res.statusCode < 400 && loc && left > 0) {
          step(new URL(loc, target).toString(), left - 1);
        } else {
          resolve(target);
        }
      });
      req.on('error', reject);
      req.setTimeout(12000, () => req.destroy(new Error('短链解析超时')));
    };
    step(url, hops);
  });
}

async function resolveAwemeId(text) {
  const url = downloader.extractUrl(text);
  if (!url) throw new Error('没在文本里认出链接');
  if (!/douyin|iesdouyin/i.test(url)) throw new Error('热评目前只支持抖音');
  const direct = idFromUrl(url);
  if (direct) return direct;
  const final = await follow(url);
  const id = idFromUrl(final);
  if (!id) throw new Error('这条链接里找不到作品 ID（可能是主页或合集）');
  return id;
}

function touchIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(dispose, IDLE_CLOSE);
}

/** 页面内求值，带超时；页面没导航成功时不让调用方无限等 */
function execJs(target, code, ms = 20000) {
  return Promise.race([
    target.webContents.executeJavaScript(code, true),
    new Promise((_, reject) => setTimeout(() => reject(new Error('页面无响应')), ms))
  ]);
}

async function ensureWindow() {
  if (win && !win.isDestroyed()) {
    touchIdle();
    return win;
  }
  if (warming) return warming;
  warming = (async () => {
    const w = new BrowserWindow({
      width: 1024,
      height: 768,
      show: false,
      webPreferences: {
        images: false,
        // 每次都用一次性分区：持久化的旧 ttwid 一旦被抖音标记，之后每次开窗都直接吃验证码页。
        // 换干净会话等于换一个新访客，实测标题恢复为「抖音-记录美好生活」并正常下发 ttwid。
        partition: 'cmt-' + Date.now()
      }
    });
    // 用普通 Chrome UA：Electron 默认 UA 会被抖音直接甩到验证码中间页
    w.webContents.setUserAgent(UA);
    w.webContents.setAudioMuted(true);
    const loaded = await Promise.race([
      w.loadURL(HOME).then(() => 'ok').catch((e) => 'err:' + e.message),
      new Promise((r) => setTimeout(() => r('timeout'), 20000))
    ]);
    log('load', loaded, w.webContents.getURL().slice(0, 60));

    // 等 ttwid 落地：HttpOnly，document.cookie 读不到，只能从 session 里查；没有它接口返回空
    const started = Date.now();
    while (Date.now() - started < 15000) {
      const list = await w.webContents.session.cookies.get({ name: 'ttwid' }).catch(() => []);
      if (list.length) break;
      await new Promise((r) => setTimeout(r, 350));
    }
    const title = await execJs(w, 'document.title', 4000).catch(() => '');
    log('warm done in', Date.now() - started, 'ms title=', title);
    if (/验证|captcha|安全验证/i.test(String(title))) {
      dispose();
      throw new Error('抖音要求人机验证，等几分钟再试（或先在窗口里手动开一次抖音页面）');
    }
    win = w;
    touchIdle();
    return w;
  })();
  try {
    return await warming;
  } finally {
    warming = null;
  }
}

function pageScript(awemeId, maxPages, withReply) {
  return `(async () => {
    const base = 'https://www.douyin.com/aweme/v1/web/comment/list/?aweme_id=${awemeId}'
      + '&count=20&aid=6383&device_platform=webapp&channel=channel_pc_web&item_type=0';
    const seen = new Map();
    let cursor = 0;
    let pages = 0;
    let total = 0;
    for (let i = 0; i < ${maxPages}; i++) {
      let j = null;
      for (let attempt = 0; attempt < 3 && !j; attempt++) {
        const r = await fetch(base + '&cursor=' + cursor, { credentials: 'include' });
        if (r.status === 200) {
          const txt = await r.text();
          if (txt) { try { j = JSON.parse(txt); } catch (e) { j = null; } }
        }
        if (!j) await new Promise((res) => setTimeout(res, 700));
      }
      if (!j) return JSON.stringify({ error: '评论接口没有返回数据（可能被风控拦截，稍后重试）' });
      if (j.status_code !== 0) return JSON.stringify({ error: '评论接口 status_code=' + j.status_code });
      total = j.total || 0;
      pages++;
      for (const c of j.comments || []) if (!seen.has(c.cid)) seen.set(c.cid, c);
      if (!j.has_more) break;
      cursor = j.cursor || (cursor + 20);
    }
    const list = [...seen.values()].map((c) => ({
      cid: c.cid,
      text: c.text || '',
      digg: c.digg_count || 0,
      ip: c.ip_label || '',
      replies: c.reply_comment_total || 0,
      hot: !!c.is_hot,
      time: (c.create_time || 0) * 1000,
      nick: (c.user && c.user.nickname) || '',
      uid: (c.user && (c.user.sec_uid || c.user.uid)) || '',
      reply: ${withReply ? `(c.reply_comment || []).slice(0, 3).map((x) => ({ nick: (x.user && x.user.nickname) || '', text: x.text || '', digg: x.digg_count || 0 }))` : '[]'}
    }));
    return JSON.stringify({ total, pages, list });
  })()`;
}

/**
 * 取相对高赞热评
 * @param {{text:string, limit?:number, maxPages?:number}} payload
 */
async function topComments(payload = {}) {
  const limit = Math.min(Math.max(Number(payload.limit) || 12, 1), 50);
  const maxPages = Math.min(Math.max(Number(payload.maxPages) || 4, 1), 20);
  const withReply = payload.withReply !== false;

  const awemeId = await resolveAwemeId(payload.text);
  const w = await ensureWindow();
  const started = Date.now();

  let raw;
  try {
    raw = await execJs(w, pageScript(awemeId, maxPages, withReply), 30000);
  } catch (e) {
    throw new Error('评论抓取失败：' + e.message);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new Error('评论接口没有返回 JSON（可能被风控拦截）');
  }
  if (data.error) throw new Error(data.error);

  const all = data.list || [];
  const sorted = all.slice().sort((a, b) => b.digg - a.digg || b.time - a.time);
  const picked = sorted.filter((c) => c.digg > 0).slice(0, limit);
  const rest = sorted.filter((c) => c.digg === 0).slice(0, Math.max(0, limit - picked.length));

  return {
    awemeId,
    total: data.total,
    scanned: all.length,
    pages: data.pages,
    hot: all.filter((c) => c.hot).length,
    ms: Date.now() - started,
    comments: picked.concat(rest)
  };
}

function dispose() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
}

function warm() {
  ensureWindow().catch(() => {});
  return true;
}

// warm 仍保留导出，但热评窗口不再在解析时自动预热：点「看热评」才由 topComments 拉起
module.exports = { topComments, resolveAwemeId, warm, dispose };
