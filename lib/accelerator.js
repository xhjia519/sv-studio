'use strict';

const fsp = require('fs').promises;
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const net = require('./net');
const disk = require('./disk');

const MIN_SIZE = 2 * 1024 * 1024;
const MAX_RETRY = 3;
const IDLE_TIMEOUT = 20000;
const SEGMENT_MIN = 1024 * 1024;
const SEGMENT_MAX = 16 * 1024 * 1024;
const PENDING_MIN = 32 * 1024 * 1024;
const PENDING_MAX = 96 * 1024 * 1024;
const META_EVERY_MS = 1500;
const PROGRESS_EVERY_MS = 200;
const SPEED_WINDOW_MS = 2500;

function cancelError() {
  return Object.assign(new Error('已取消'), { code: 'CANCELLED' });
}

function isCancel(err) {
  return !!(err && err.code === 'CANCELLED');
}

function fatalError(message, code) {
  const err = Object.assign(new Error(message), { fatal: true });
  if (code) err.code = code;
  return err;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeFilename(name) {
  const base = path.basename(String(name || 'video'));
  return base.replace(/[\\/:*?"<>|]+/g, '_') || 'video';
}

function uniquePath(filePath) {
  if (!fs.existsSync(filePath)) return filePath;
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext);
  for (let i = 2; i < 1000; i += 1) {
    const candidate = path.join(dir, `${base} (${i})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return filePath;
}

function waiters() {
  const list = [];
  return {
    wait() {
      return new Promise((resolve) => {
        const entry = () => resolve();
        list.push(entry);
        setTimeout(() => {
          const i = list.indexOf(entry);
          if (i >= 0) list.splice(i, 1);
          resolve();
        }, 400);
      });
    },
    wake() {
      const all = list.splice(0, list.length);
      all.forEach((fn) => fn());
    }
  };
}

async function probe(url, headers, signal) {
  const { res } = await net.openStream(url, Object.assign({}, headers, { Range: 'bytes=0-0' }), signal);
  const status = res.statusCode;
  const h = res.headers || {};
  let size = 0;
  if (status === 206 && h['content-range']) {
    const m = /\/(\d+)\s*$/.exec(h['content-range']);
    if (m) size = Number(m[1]);
  } else if (status === 200) {
    size = Number(h['content-length'] || 0);
  }
  const ranges = status === 206 && size > 0;
  res.destroy();
  return { size, ranges, etag: h.etag || '', type: h['content-type'] || '' };
}

function loadMeta(metaPath) {
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (meta && meta.version === 2 && Number.isFinite(meta.completed)) return meta;
  } catch { /* 无断点或已损坏 */ }
  return null;
}

function cleanup(partPath, metaPath) {
  try { fs.unlinkSync(partPath); } catch { /* ignore */ }
  try { fs.unlinkSync(metaPath); } catch { /* ignore */ }
}

function planSegments(size, from, segmentSize) {
  const segments = [];
  for (let start = from; start < size; start += segmentSize) {
    segments.push({ start, end: Math.min(size, start + segmentSize) });
  }
  return segments;
}

/**
 * 多连接分片下载（网络乱序取、磁盘顺序落）。
 *
 * 旧实现让 N 个流各自用 r+ 随机定位写同一个文件，在 U 盘 / exFAT 上
 * 每次写都要等控制器排队：实测 16 线程只有 0.5 MB/s，比单线程还慢，
 * 且把 libuv 线程池占满导致主进程与界面卡顿。
 * 现在网络连接依然并发，但所有分片通过单一写队列按文件偏移严格递增落盘，
 * 并且用背压限制内存中待写数据量，慢盘不再拖死主进程。
 *
 * 源站不支持 Range、文件过小或探测失败时返回 null，由调用方回退单流下载。
 */
async function download(opts) {
  const {
    url,
    outDir,
    filename,
    signal,
    onProgress,
    minBytes = 1024,
    connections = -1,
    referer = '',
    unique = false,
    hint = ''
  } = opts;

  if (!/^https?:\/\//i.test(String(url || ''))) return null;

  const dir = outDir || 'D:\\Downloads';
  const name = safeFilename(filename);
  try {
    await fsp.mkdir(dir, { recursive: true });
  } catch (err) {
    throw fatalError(disk.friendlyFsError(err, dir));
  }

  const headers = { Referer: referer || 'https://www.bilibili.com/' };

  let info;
  try {
    info = await probe(url, headers, signal);
  } catch (err) {
    if (isCancel(err)) throw err;
    return null;
  }
  if (!info.ranges || !info.size || info.size < MIN_SIZE) return null;

  const probeInfo = await disk.probe(dir).catch(() => null);
  const plan = disk.planConcurrency({
    requested: connections,
    size: info.size,
    diskMbps: probeInfo ? probeInfo.mbps : null
  });
  const conn = Math.max(1, plan.connections);
  const segSize = Math.max(SEGMENT_MIN, Math.min(SEGMENT_MAX, plan.segmentSize));
  const pendingCap = Math.max(PENDING_MIN, Math.min(PENDING_MAX, conn * segSize * 2));

  const key = crypto.createHash('md5').update(name).digest('hex').slice(0, 10);
  const partPath = path.join(dir, `.${name}.${key}.part`);
  const metaPath = `${partPath}.json`;

  // ---- 断点续传（v2：part 文件本身就是已完成的连续前缀）----
  // v1.14 起 etag 只当参考：抖音/B站这类 CDN 重新解析后 etag 常变（换节点、换签名），
  // 旧逻辑要求 etag 完全一致，结果「重新解析后只能从 0 重下」——长视频正是死在这里。
  // 现在只要总长度一致就续传，etag 变化单独记下来便于排查。
  const cached = loadMeta(metaPath);
  let resumeFrom = 0;
  let etagChanged = false;
  if (cached && cached.size === info.size) {
    etagChanged = !!cached.etag && !!info.etag && cached.etag !== info.etag;
    try {
      const st = await fsp.stat(partPath);
      if (st.isFile() && st.size > 0) {
        resumeFrom = Math.max(0, Math.min(st.size, Number(cached.completed) || 0));
      }
    } catch {
      resumeFrom = 0;
    }
  }

  let fh;
  try {
    if (resumeFrom > 0) {
      fh = await fsp.open(partPath, 'r+');
      const st = await fh.stat();
      if (st.size !== resumeFrom) await fh.truncate(resumeFrom);
    } else {
      cleanup(partPath, metaPath);
      fh = await fsp.open(partPath, 'w');
    }
  } catch (err) {
    throw fatalError(disk.friendlyFsError(err, dir));
  }

  const segments = planSegments(info.size, resumeFrom, segSize);

  let completed = resumeFrom;
  let pendingBytes = 0;
  let failed = null;
  const ready = new Map();
  const writerWait = waiters();
  const workerWait = waiters();
  let closed = false;

  const saveMeta = async (value) => {
    await fsp.writeFile(metaPath, JSON.stringify({
      version: 2, size: info.size, etag: info.etag || '', completed: value
    }), 'utf8').catch(() => {});
  };

  const closeOnce = async () => {
    if (closed) return;
    closed = true;
    await fh.close().catch(() => {});
  };

  await saveMeta(resumeFrom);

  // ---- 进度：瞬时速度用滑动窗口，避免旧版「累计平均值」看起来一直很慢 ----
  const startedAt = Date.now();
  let lastEmit = 0;
  let lastMeta = Date.now();
  const samples = [];

  function emit(force, final) {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastEmit < PROGRESS_EVERY_MS) return;
    lastEmit = now;

    // 进度只按「实际写入磁盘的字节」统计。旧公式把内存里已取回、未落盘的
    // pendingBytes 也计入，多线程时进度条会提前到 100%，而磁盘还在顺序写
    // 最后一段（慢盘上长达几十秒），看起来像「进度条跑完却一直不完成」。
    const got = final ? info.size : completed;
    samples.push({ t: now, b: got });
    while (samples.length > 2 && now - samples[0].t > SPEED_WINDOW_MS) samples.shift();
    const first = samples[0];
    const span = (now - first.t) / 1000;
    const speed = final
      ? info.size / Math.max(0.3, (now - startedAt) / 1000)
      : (samples.length > 1 && span > 0.2 ? Math.max(0, (got - first.b) / span) : 0);

    onProgress({
      received: got,
      total: info.size,
      speed,
      percent: Math.min(100, (got / info.size) * 100),
      connections: conn,
      diskMbps: plan.diskMbps,
      hint
    });
  }

  function persist(force) {
    const now = Date.now();
    if (!force && now - lastMeta < META_EVERY_MS) return;
    lastMeta = now;
    saveMeta(completed).catch(() => {});
  }

  // ---- 取一个分片到内存：失败绝不落盘，避免污染续传数据 ----
  function fetchSegment(seg) {
    const want = seg.end - seg.start;
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, buf) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(buf);
      };

      net.openStream(url, Object.assign({}, headers, { Range: `bytes=${seg.start}-${seg.end - 1}` }), signal)
        .then(({ res, req }) => {
          if (res.statusCode !== 206) {
            res.resume();
            const expired = res.statusCode === 403 || res.statusCode === 404 || res.statusCode === 410;
            // EXPIRED 由上层统一处理：重新解析拿新直链后接着断点下（见 downloader.downloadFile）
            done(expired
              ? fatalError(`分片请求被拒绝：HTTP ${res.statusCode}（直链已过期）`, 'EXPIRED')
              : new Error(`分片请求被拒绝：HTTP ${res.statusCode}`));
            return;
          }

          const buf = Buffer.allocUnsafe(Math.max(0, want));
          let off = 0;
          let idle = null;

          const stopIdle = () => { if (idle) { clearTimeout(idle); idle = null; } };
          const fail = (err) => {
            stopIdle();
            try { res.destroy(); } catch { /* ignore */ }
            try { req.destroy(); } catch { /* ignore */ }
            done(err);
          };
          const armIdle = () => {
            stopIdle();
            idle = setTimeout(() => fail(new Error('连接停滞超过 20 秒')), IDLE_TIMEOUT);
          };
          armIdle();

          res.on('data', (chunk) => {
            if (settled) return;
            if (signal && signal.aborted) { fail(cancelError()); return; }
            if (off + chunk.length > want) { fail(new Error('分片数据超出请求范围')); return; }
            chunk.copy(buf, off);
            off += chunk.length;
            armIdle();
          });
          res.on('aborted', () => fail(new Error('连接被中断')));
          res.on('error', (err) => fail(err));
          res.on('end', () => {
            stopIdle();
            if (signal && signal.aborted) { done(cancelError()); return; }
            if (off !== want) { done(new Error(`分片不完整（${off}/${want} 字节）`)); return; }
            done(null, buf);
          });
        })
        .catch((err) => done(isCancel(err) ? err : err));
    });
  }

  // ---- 唯一写队列：按文件偏移严格递增写，慢盘也能跑满顺序写带宽 ----
  async function writer() {
    while (completed < info.size) {
      if (failed) return;
      if (signal && signal.aborted) return;
      const item = ready.get(completed);
      if (!item) {
        await writerWait.wait();
        continue;
      }
      // 保留 item 直到整段写完（部分写入时下一轮继续用同一个 Buffer）
      try {
        while (item.off < item.length) {
          const { bytesWritten } = await fh.write(
            item.buf,
            item.off,
            item.length - item.off,
            completed
          );
          if (!bytesWritten) throw new Error('磁盘写入返回 0 字节');
          item.off += bytesWritten;
          // 边写边推进进度，慢盘上进度条也不会长时间不动
          completed += bytesWritten;
          pendingBytes -= bytesWritten;
          emit(false);
        }
      } catch (err) {
        ready.delete(item.start);
        failed = fatalError(disk.friendlyFsError(err, dir));
        workerWait.wake();
        writerWait.wake();
        emit(true);
        return;
      }
      ready.delete(item.start);
      workerWait.wake();
      persist(false);
    }
  }

  // ---- 并发取数据 ----
  let cursor = 0;
  async function worker() {
    while (!failed && !(signal && signal.aborted)) {
      const seg = segments[cursor];
      if (!seg) return;

      const size = seg.end - seg.start;
      while (pendingBytes + size > pendingCap && !failed) {
        if (signal && signal.aborted) return;
        await workerWait.wait();
      }
      if (failed || (signal && signal.aborted)) return;
      cursor += 1;

      for (let attempt = 1; attempt <= MAX_RETRY; attempt += 1) {
        if (signal && signal.aborted) return;
        try {
          const buf = await fetchSegment(seg);
          pendingBytes += buf.length;
          ready.set(seg.start, { start: seg.start, buf, length: buf.length, off: 0 });
          writerWait.wake();
          emit(false);
          break;
        } catch (err) {
          if (isCancel(err) || err.fatal) {
            failed = err;
            writerWait.wake();
            workerWait.wake();
            return;
          }
          if (attempt >= MAX_RETRY) {
            failed = new Error(`分片下载失败：${err.message}`);
            writerWait.wake();
            workerWait.wake();
            return;
          }
          await sleep(400 * attempt + Math.floor(Math.random() * 250));
        }
      }
    }
  }

  const jobs = [writer()];
  for (let i = 0; i < conn; i += 1) jobs.push(worker());

  emit(true);

  await Promise.all(jobs);

  if (signal && signal.aborted) {
    await saveMeta(completed);
    await closeOnce();
    writerWait.wake();
    workerWait.wake();
    throw cancelError();
  }

  if (failed) {
    await saveMeta(completed);
    await closeOnce();
    writerWait.wake();
    workerWait.wake();
    throw failed;
  }

  if (completed < info.size) {
    await saveMeta(completed);
    await closeOnce();
    throw new Error('部分分片未完成，断点已保留，再点一次下载即可继续');
  }

  await closeOnce();

  let stat;
  try {
    stat = await fsp.stat(partPath);
  } catch (err) {
    throw fatalError(disk.friendlyFsError(err, dir));
  }
  if (stat.size !== info.size) {
    cleanup(partPath, metaPath);
    throw new Error(`文件大小校验失败（${stat.size}/${info.size}）`);
  }
  if (stat.size < minBytes) {
    cleanup(partPath, metaPath);
    throw new Error(`文件仅 ${stat.size} 字节，可能是错误响应而非媒体文件`);
  }

  let finalPath = path.join(dir, name);
  if (unique) finalPath = uniquePath(finalPath);

  try {
    if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
    fs.renameSync(partPath, finalPath);
  } catch (err) {
    throw fatalError(disk.friendlyFsError(err, dir));
  }
  try { fs.unlinkSync(metaPath); } catch { /* ignore */ }

  emit(true, true);

  return {
    path: finalPath,
    bytes: info.size,
    resumed: resumeFrom > 0,
    etagChanged,
    connections: conn,
    diskMbps: plan.diskMbps
  };
}

module.exports = { download };
