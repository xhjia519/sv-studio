'use strict';

const fs = require('fs');
const path = require('path');

const downloader = require('./downloader');
const disk = require('./disk');

const FAST_DISK_MBPS = 15;
const ITEM_PARALLEL_FAST = 3;
const ITEM_PARALLEL_SLOW = 1;

function cleanName(value, maxLen = 60) {
  let s = String(value || '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^_+|_+$/g, '');
  if (s.length > maxLen) s = s.slice(0, maxLen).replace(/^_+|_+$/g, '');
  return s || 'video';
}

function pad4(n) {
  return String(n).padStart(4, '0');
}

function readRows(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const rows = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cols = trimmed.split('\t');
    if (!/^https?:\/\//i.test(cols[0])) continue;
    rows.push({
      link: cols[0].trim(),
      title: cols.length > 1 ? String(cols[1] || '').trim() : '',
      up: cols.length > 2 ? String(cols[2] || '').trim() : ''
    });
  }
  return rows;
}

function existingFile(dir, base) {
  for (const ext of ['mp4', 'mov', 'webm', 'flv', 'm4v', 'jpg', 'jpeg', 'png', 'webp']) {
    const candidate = path.join(dir, `${base}.${ext}`);
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() && st.size > 10 * 1024) return candidate;
    } catch { /* 不存在 */ }
  }
  return null;
}

function createLimiter(max) {
  let running = 0;
  const queue = [];
  const next = () => {
    if (running >= max) return;
    const job = queue.shift();
    if (!job) return;
    running += 1;
    Promise.resolve()
      .then(job.task)
      .then(job.resolve, job.reject)
      .finally(() => { running -= 1; next(); });
  };
  return (task) => new Promise((resolve, reject) => {
    queue.push({ task, resolve, reject });
    next();
  });
}

/**
 * 原生批量下载：替代 PowerShell + curl 单连接逐条下载。
 * 每条视频复用 accelerator 的多连接分片与磁盘感知并发，
 * 在快速磁盘上还会并行处理多条，慢盘自动退回逐条处理。
 */
async function runBatch(opts) {
  const {
    txt,
    outDir,
    max = 0,
    delay = 0,
    force = false,
    noIndex = false,
    quality = '',
    signal,
    log,
    onItem,
    onSummary,
    onProgress
  } = opts;

  const rows = readRows(txt);
  if (!rows.length) throw new Error('TXT 里没有找到任何 http(s) 链接');

  const dir = outDir || 'D:\\Downloads';
  fs.mkdirSync(dir, { recursive: true });

  const total = max > 0 && max < rows.length ? max : rows.length;
  const stamp = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const errLog = path.join(
    dir,
    `download_errors_${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}_${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}.txt`
  );

  const probe = await disk.probe(dir).catch(() => null);
  const diskMbps = probe && probe.mbps ? probe.mbps : null;
  const itemParallel = diskMbps && diskMbps >= FAST_DISK_MBPS ? ITEM_PARALLEL_FAST : ITEM_PARALLEL_SLOW;

  log(`[批量] 读入列表: ${txt}`, 'info');
  log(`[批量] 共 ${rows.length} 条, 本次处理 ${total} 条, 输出目录 ${dir}`, 'info');
  log(`[批量] 已存在文件${force ? '将被覆盖' : '自动跳过'}`, 'info');
  if (diskMbps) {
    log(`[批量] 保存盘写入约 ${diskMbps} MB/s，${itemParallel > 1 ? `并行处理 ${itemParallel} 条` : '逐条下载（慢盘不并行）'}`, 'info');
  }

  let ok = 0;
  let skip = 0;
  let fail = 0;
  const failList = [];

  const limit = createLimiter(itemParallel);
  const tasks = [];

  for (let i = 0; i < total; i += 1) {
    const row = rows[i];
    const no = i + 1;

    tasks.push(limit(async () => {
      if (signal && signal.aborted) return;
      const prefix = noIndex ? '' : `${pad4(no)}_`;

      if (delay > 0 && i > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay * 1000));
      }
      if (signal && signal.aborted) return;

      try {
        const media = await downloader.parseShare(row.link);
        const titleHint = media.title || row.title || 'video';
        const base = cleanName(prefix + titleHint);
        // v1.14：按配置的画质档位取流（原画体积最大，默认仍走原画）
        const picked = downloader.pickQuality(media, quality);
        const qualityTag = picked.item && picked.item.key !== 'original' ? `（${picked.item.label}）` : '';
        if (!force) {
          const hit = existingFile(dir, base);
          if (hit) {
            skip += 1;
            log(`  [${no}/${total}] 跳过(已存在): ${titleHint}`, 'warn');
            onItem({ status: 'skip', no, total, title: titleHint, path: hit });
            return;
          }
        }

        let saved = null;
        if (picked.url && media.type !== 'image') {
          saved = await downloader.downloadFile({
            url: picked.url,
            outDir: dir,
            filename: base,
            signal,
            onProgress: onProgress
              ? (p) => onProgress(Object.assign({}, p, { no, itemTotal: total, title: titleHint }))
              : undefined,
            // 批量里长视频同样会过期，用原短链重新解析后接着续传
            resolveUrl: async () => {
              const again = await downloader.parseShare(row.link);
              const next = downloader.pickQuality(again, quality);
              return next && next.url ? next.url : (again && again.url) || '';
            },
            onNotice: (text) => log(`  [${no}/${total}] ${titleHint}：${text}`, 'warn')
          });
        } else {
          const groups = (media.livePhotos && media.livePhotos.length)
            ? media.livePhotos.map((p, idx) => ({ type: 'live', image: p.image, video: p.video, idx }))
            : (media.images || []).map((u, idx) => ({ type: 'image', image: u, video: '', idx }));

          if (!groups.length) throw new Error('没有可下载的媒体直链');

          for (const g of groups) {
            const seq = String(g.idx + 1).padStart(2, '0');
            const tap = groups.length > 1 ? `${base}_${seq}` : base;
            if (g.image) {
              await downloader.downloadMedia({
                url: g.image, outDir: dir, filename: `${tap}${g.type === 'live' ? '_照片' : ''}`, kind: 'image', signal
              });
            }
            if (g.video) {
              await downloader.downloadMedia({
                url: g.video, outDir: dir, filename: `${tap}_视频`, kind: 'video', signal,
                onProgress: onProgress
                  ? (p) => onProgress(Object.assign({}, p, { no, itemTotal: total, title: titleHint }))
                  : undefined
              });
            }
          }
        }

        ok += 1;
        const sizeMb = saved ? (saved.bytes / 1048576).toFixed(2) : '—';
        log(`  [${no}/${total}] 完成 ${titleHint}${qualityTag} -> ${sizeMb} MB`, 'ok');
        onItem({ status: 'ok', no, total, title: titleHint, size: saved ? Number(sizeMb) : 0, path: saved ? saved.path : '' });
      } catch (err) {
        if (signal && signal.aborted) return;
        const message = err && err.message ? err.message : String(err);
        fail += 1;
        const line = `[${no}/${total}] ${row.link} => ${message}`;
        failList.push(line);
        log(`  [失败] ${line}`, 'err');
        onItem({ status: 'fail', no, total, link: row.link, message });
      }
    }));
  }

  await Promise.all(tasks);

  if (failList.length) {
    try {
      fs.writeFileSync(errLog, `${failList.join('\n')}\n`, 'utf8');
      log(`失败清单: ${errLog}`, 'warn');
    } catch { /* 写失败不影响结果 */ }
  }

  log('================================================', 'info');
  log(`[汇总] 成功 ${ok} / 跳过 ${skip} / 失败 ${fail}（本次处理 ${total} 条）`, 'ok');
  if (total < rows.length) {
    log(`提示: 还有 ${rows.length - total} 条未处理, 重跑同一命令会自动跳过已下载的, 从断点继续`, 'info');
  }

  if (onSummary) onSummary({ ok, skip, fail, total, errorFile: failList.length ? errLog : '' });
  return { ok, skip, fail, total, cancelled: !!(signal && signal.aborted) };
}

module.exports = { runBatch, readRows, cleanName };
