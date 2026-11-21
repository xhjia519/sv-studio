'use strict';

// B 站收藏夹 → b23.tv 短链（原 bili_fav_shortlinks.py 的 Node 移植版）
// 仅使用 Node 内置模块，打包后无需 Python 环境。

const https = require('https');
const fs = require('fs');
const path = require('path');

const API = 'https://api.bilibili.com/x/v3/fav/resource/list';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';
const PS = 20;

const ERROR_HINTS = {
  '-400': '参数错误：收藏夹 ID 可能不正确',
  '-403': '无权访问：私密收藏夹需要登录凭据（填写 SESSDATA）',
  '-412': '被风控拦截：请求过于频繁或 IP 异常，请稍后再试或提供登录凭据',
  '-101': '账号未登录：该内容需要登录后访问（提供 SESSDATA 可解决）',
  '-404': '收藏夹不存在或已删除'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function abortError() {
  return Object.assign(new Error('已取消'), { code: 'CANCELLED' });
}

function getJson(url, sessdata, signal) {
  return new Promise((resolve, reject) => {
    const headers = {
      'User-Agent': UA,
      Referer: 'https://space.bilibili.com/',
      Accept: 'application/json, text/plain, */*'
    };
    if (sessdata) headers.Cookie = `SESSDATA=${sessdata}`;

    const req = https.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const status = res.statusCode || 0;
        if (status !== 200) {
          const err = new Error(`HTTP ${status}`);
          err.status = status;
          reject(err);
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (e) {
          reject(new Error('返回内容不是合法 JSON'));
        }
      });
    });
    req.setTimeout(20000, () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    if (signal) {
      signal.req = req;
      if (signal.aborted) req.destroy(abortError());
    }
  });
}

async function getJsonWithRetry(url, sessdata, signal, retries = 3) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    if (signal && signal.aborted) throw abortError();
    try {
      return await getJson(url, sessdata, signal);
    } catch (err) {
      if (signal && signal.aborted) throw abortError();
      lastErr = err.message;
      const status = err.status;
      if (status && ![412, 403, 502].includes(status)) break;
      await sleep(1200 * attempt);
    }
  }
  throw new Error(`请求失败（已重试 ${retries} 次）: ${lastErr}`);
}

function parseInputs(texts) {
  const out = [];
  for (const raw of texts) {
    const text = String(raw).trim();
    let uid = null;
    let fid = null;
    let mediaId = null;

    let m = text.match(/space\.bilibili\.com\/(\d+)/);
    if (m) uid = Number(m[1]);
    m = text.match(/[?&]media_id=(\d+)/);
    if (m) mediaId = Number(m[1]);
    m = text.match(/[?&]fid=(\d+)/);
    if (m) fid = Number(m[1]);

    if (uid === null && fid === null && mediaId === null) {
      m = text.match(/\d+/);
      if (!m) throw new Error(`无法从输入中解析收藏夹 ID: ${text}`);
      mediaId = Number(m[0]);
    }

    const candidates = [];
    if (mediaId) candidates.push(mediaId);
    if (fid !== null) {
      if (String(fid).length >= 10) candidates.push(fid);
      if (uid !== null) candidates.push(fid * 100 + (uid % 100));
      candidates.push(fid * 100);
      if (String(fid).length < 10) candidates.push(fid);
    }

    const seen = new Set();
    const uniq = [];
    for (const c of candidates) {
      if (!seen.has(c)) {
        seen.add(c);
        uniq.push(c);
      }
    }
    out.push({ raw: text, candidates: uniq });
  }
  return out;
}

async function fetchPage(mediaId, pn, sessdata, signal) {
  const url = `${API}?media_id=${mediaId}&pn=${pn}&ps=${PS}&order=mtime&type=0&tid=0`;
  const j = await getJsonWithRetry(url, sessdata, signal);
  if (j.code !== 0) {
    const hint = ERROR_HINTS[String(j.code)] || j.message || '未知错误';
    throw new Error(`B站返回 code=${j.code}: ${hint}`);
  }
  const data = j.data;
  if (!data) {
    throw new Error('B站返回了空数据（收藏夹不存在、为空、私密未登录或被风控）');
  }
  return data;
}

async function fetchAll(mediaId, sessdata, delay, signal, log) {
  const items = [];
  let title = `fav_${mediaId}`;
  let pn = 1;
  let total = null;

  for (;;) {
    if (signal && signal.aborted) throw abortError();
    const data = await fetchPage(mediaId, pn, sessdata, signal);
    const info = data.info || {};
    if (info.title) title = info.title;
    const medias = data.medias || [];

    for (const it of medias) {
      const bv = it.bvid || it.bv_id;
      if (!bv) continue;
      items.push({
        bvid: bv,
        title: (it.title || '').trim(),
        up: ((it.upper || {}).name || '').trim()
      });
    }

    if (total === null) total = info.media_count || 0;
    log(`    第 ${pn} 页: +${medias.length} 条 (累计 ${items.length}/${total || '?'})`);

    if (!medias.length || data.has_more === false || (total && items.length >= total)) break;
    pn += 1;
    await sleep(delay * 1000);
  }
  return { title, items };
}

function sanitize(name) {
  const s = String(name || '')
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return s || 'untitled';
}

async function run(opts = {}) {
  const folders = (opts.folders || []).map((s) => String(s).trim()).filter(Boolean);
  if (!folders.length) throw new Error('请填写收藏夹链接或 ID');

  const outDir = opts.outDir || '.';
  const withTitle = !!opts.withTitle;
  const sessdata = opts.sessdata || process.env.BILI_SESSDATA || '';
  const delay = Number(opts.delay) >= 0 ? Number(opts.delay) : 0.5;
  const signal = opts.signal || { aborted: false };
  const log = opts.log || (() => {});
  const onFile = opts.onFile || (() => {});

  const parsed = parseInputs(folders);
  fs.mkdirSync(outDir, { recursive: true });
  let exitCode = 0;

  for (const p of parsed) {
    if (signal.aborted) throw abortError();
    log(`[收藏夹] ${p.raw}`);

    let data = null;
    let usedId = null;
    for (const cand of p.candidates) {
      if (signal.aborted) throw abortError();
      try {
        const probe = await fetchPage(cand, 1, sessdata, signal);
        const medias = probe.medias || [];
        const mc = (probe.info || {}).media_count || 0;
        if (medias.length || mc > 0) {
          data = probe;
          usedId = cand;
          log(`    确认收藏夹编号 media_id = ${cand}`);
          break;
        }
        log(`    候选 ${cand}: 空收藏夹或无权访问，尝试下一候选`);
      } catch (err) {
        if (err.code === 'CANCELLED') throw err;
        log(`    候选 ${cand}: ${err.message}`);
      }
    }

    if (data === null) {
      log('    [失败] 所有候选 ID 均无法取得内容（可能为空夹/私密夹/风控）');
      exitCode = 1;
      continue;
    }

    let title;
    let items;
    try {
      const res = await fetchAll(usedId, sessdata, delay, signal, log);
      title = res.title;
      items = res.items;
    } catch (err) {
      if (err.code === 'CANCELLED') throw err;
      log(`    [失败] ${err.message}`);
      exitCode = 1;
      continue;
    }

    if (!items.length) {
      log('    [警告] 收藏夹内没有可解析的视频（可能全部失效或为非视频内容）');
      exitCode = 1;
      continue;
    }

    const outPath = path.join(outDir, `fav_${usedId}_${sanitize(title)}.txt`);
    const lines = items.map((it) => {
      const link = `https://b23.tv/${it.bvid}`;
      return withTitle ? `${link}\t${it.title}\t${it.up}` : link;
    });
    fs.writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');

    log(`    [完成] 共 ${items.length} 条短链 -> ${path.resolve(outPath)}`);
    log(`    收藏夹《${title}》预览:`);
    for (const it of items.slice(0, 3)) {
      log(`      https://b23.tv/${it.bvid}  ${it.title}`);
    }
    if (items.length > 3) log(`      ... 其余 ${items.length - 3} 条见输出文件`);

    onFile({ path: path.resolve(outPath), count: items.length });
  }

  return exitCode;
}

module.exports = { run, parseInputs };
