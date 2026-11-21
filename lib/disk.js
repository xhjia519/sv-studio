'use strict';

const fsp = require('fs').promises;
const path = require('path');

const PROBE_BYTES = 2 * 1024 * 1024;
const PROBE_CHUNK = 256 * 1024;
const PROBE_TIMEOUT_MS = 2500;

// 每个盘只探测一次（慢盘探测本身要花时间，不能每次下载都做）
const cache = new Map();

function volumeOf(dir) {
  try {
    return path.parse(path.resolve(dir)).root.toLowerCase();
  } catch {
    return '';
  }
}

function now() {
  return Number(process.hrtime.bigint()) / 1e6;
}

/**
 * 探测目标目录的顺序写速度（MB/s）。
 * 顺序「追加」写是 USB / exFAT 盘唯一稳定高效的模式，用它作为并发决策依据。
 * 返回 { mbps } 或 null（探测失败时不影响下载，只退回默认并发）。
 */
async function probe(dir) {
  const vol = volumeOf(dir);
  if (!vol) return null;
  if (cache.has(vol)) return cache.get(vol);

  const file = path.join(dir, `.xmax-write-probe-${process.pid}.bin`);
  const chunk = Buffer.alloc(PROBE_CHUNK, 0x5a);
  let handle = null;
  let mbps = null;

  try {
    handle = await fsp.open(file, 'w');
    const started = now();
    let written = 0;
    let timedOut = false;
    while (written < PROBE_BYTES) {
      await handle.write(chunk, 0, PROBE_CHUNK);
      written += PROBE_CHUNK;
      if (now() - started > PROBE_TIMEOUT_MS) { timedOut = true; break; }
    }
    // 必须落盘，否则测到的是系统写缓存而不是真实磁盘速度
    await handle.sync().catch(() => {});
    const ms = now() - started;
    if (ms > 0 && written > 0) {
      mbps = Number(((written / 1024 / 1024) / (ms / 1000)).toFixed(1));
      if (timedOut && mbps > 3) mbps = 3;
    }
  } catch {
    mbps = null;
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fsp.unlink(file).catch(() => {});
  }

  const result = { mbps, volume: vol };
  cache.set(vol, result);
  return result;
}

function planConcurrency({ requested, size, diskMbps }) {
  const raw = Number(requested);
  const auto = !Number.isFinite(raw) || raw < 0;

  let connections;
  if (raw === 0) connections = 1;
  else if (auto) connections = 8;
  else connections = Math.round(raw);
  connections = Math.max(1, Math.min(16, connections));

  // 慢盘上多连接只会互相抢闪存通道 / 磁头，线程越多反而越慢。
  // 实测 USB exFAT 盘（持续写 3 MB/s）：1 连接 22.4s，2 连接 28.4s，4/8 连接更差，
  // 所以 4 MB/s 以下直接单流——这也是顺序写物理上最优的形态。
  if (diskMbps && diskMbps < 4) connections = 1;
  else if (diskMbps && diskMbps < 8) connections = Math.min(connections, 2);
  else if (diskMbps && diskMbps < 16) connections = Math.min(connections, 4);

  // 文件太小没必要切太碎
  const bySize = Math.max(1, Math.floor(size / (2 * 1024 * 1024)));
  connections = Math.max(1, Math.min(connections, bySize, 16));

  let segmentSize = Math.floor(size / (connections * 4));
  segmentSize = Math.max(1024 * 1024, Math.min(16 * 1024 * 1024, segmentSize));
  // 慢盘用适中分片：太小增加请求数，太大则让内存里的缓冲等待过久
  if (diskMbps && diskMbps < 4) segmentSize = 4 * 1024 * 1024;
  else if (diskMbps && diskMbps < 8) segmentSize = 8 * 1024 * 1024;

  return { auto, connections, segmentSize, diskMbps: diskMbps || null };
}

/**
 * 把 Node 的磁盘错误翻译成用户能看懂、且知道怎么处理的中文。
 * 尤其是 -4094 / UNKNOWN：多半是 U 盘 / 移动硬盘掉线，旧版只抛 "unknown error, write"。
 */
function friendlyFsError(err, dir) {
  const code = err && err.code;
  const drive = volumeOf(dir) || '目标磁盘';
  const raw = err && err.message ? err.message : String(err || '');
  if (code === 'ENOSPC') return `${drive} 空间不足，无法继续写入`;
  if (code === 'EACCES') return `${drive} 没有写入权限，请换个保存目录或检查安全软件拦截`;
  if (code === 'EBUSY') return `${drive} 正被其他程序占用`;
  if (code === 'EPERM') return `${drive} 拒绝写入，请检查文件是否被占用或安全软件拦截`;
  if (code === 'ENOENT') return `${drive} 不存在或已断开，请重新连接移动盘后重试`;
  if (code === 'EROFS') return `${drive} 是只读的，无法写入`;
  if (code === 'EIO' || code === 'UNKNOWN' || (err && err.errno === -4094)) {
    return `写入 ${drive} 失败，磁盘可能已断开或数据线松动（建议把保存目录改到本机固态盘）`;
  }
  return raw || '写入失败';
}

function isDiskGone(err) {
  const code = err && err.code;
  return code === 'EIO' || code === 'ENOENT' || code === 'UNKNOWN' || (err && err.errno === -4094);
}

function resetCache() {
  cache.clear();
}

module.exports = { probe, planConcurrency, friendlyFsError, isDiskGone, resetCache, volumeOf };
