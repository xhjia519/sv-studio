'use strict';

// 定时关机 / 重启 + 临时文件清理（对齐桌面工具 ShutdownCleaner v1.0.0）
// 1. 定时关机：调用系统 shutdown.exe（-s/-r -t N，-a 取消）。管理员直接执行，
//    否则用 PowerShell Start-Process -Verb RunAs 单次提权（弹一次 UAC）。
// 2. 清理：用户临时目录（%TEMP%）用 Node fs 递归删；系统临时目录需管理员权限；
//    回收站用 PowerShell 的 Shell.Application / Clear-RecycleBin。

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PS = 'powershell.exe';
const SHUTDOWN = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'shutdown.exe');
const SYS_TEMP = path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp');
// shutdown.exe 的 -t 上限（10 年）
const MAX_SECONDS = 315360000;

let task = null; // { mode:'s'|'r', seconds, deadline }
let adminCache = null;

function runProcess(exe, args, { timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, { windowsHide: true });
    } catch (err) {
      resolve({ code: -1, out: '', err: err.message });
      return;
    }
    let out = '';
    let err = '';
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      resolve({ code, out, err });
    };
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { err += e.message; finish(-1); });
    child.on('close', (code) => finish(code));
    setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish(-1);
    }, timeout);
  });
}

function ps(command, opts) {
  return runProcess(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], opts);
}

async function isAdmin(force = false) {
  if (!force && adminCache !== null) return adminCache;
  // net session 需要管理员权限，普通用户返回「拒绝访问」（exit 2），比 IsInRole 更贴近实际能力
  const res = await runProcess('net.exe', ['session'], { timeout: 8000 });
  if (res.code === 0) adminCache = true;
  else if (/拒绝访问|access is denied/i.test(res.err || res.out)) adminCache = false;
  else if (adminCache === null) adminCache = false;
  return adminCache;
}

/* ---------------- 定时关机 ---------------- */

function publicTask() {
  if (!task) return null;
  if (Date.now() > task.deadline + 5000) {
    task = null;
    return null;
  }
  return { mode: task.mode, seconds: task.seconds, deadline: task.deadline };
}

async function status() {
  const admin = await isAdmin();
  return { admin, task: publicTask(), now: Date.now(), userTmp: os.tmpdir(), sysTmp: SYS_TEMP };
}

async function runShutdown(args) {
  // 先直接执行：管理员权限下零弹窗；被拒（exit 5 / Access denied）再走单次 UAC 提权。
  // 不依赖 isAdmin 探测结果，探测在冷启动时偶发失败会导致误判。
  const direct = await runProcess(SHUTDOWN, args, { timeout: 15000 });
  if (direct.code === 0) return { elevated: false };

  const detail = (direct.err || direct.out || '').trim();
  const denied = direct.code === 5 || /拒绝访问|access is denied/i.test(detail);
  if (!denied) {
    throw new Error(`shutdown 命令执行失败（exit ${direct.code}）${detail ? '：' + detail : ''}`);
  }

  const list = args.map((a) => `'${a}'`).join(',');
  const cmd = `Start-Process -FilePath '${SHUTDOWN}' -ArgumentList ${list} -Verb RunAs -WindowStyle Hidden -Wait`;
  const res = await ps(cmd, { timeout: 180000 });
  if (res.code !== 0) {
    const why = (res.err || res.out || '').trim();
    throw new Error(why || '已取消管理员授权，或提权执行失败');
  }
  return { elevated: true };
}

async function schedule({ seconds, mode }) {
  const sec = Math.round(Number(seconds));
  if (!Number.isFinite(sec) || sec < 1) throw new Error('时间必须大于 0');
  if (sec > MAX_SECONDS) throw new Error('时间超过上限（约 10 年）');
  const action = mode === 'r' ? 'r' : 's';
  const how = await runShutdown([`-${action}`, '-t', String(sec)]);
  task = { mode: action, seconds: sec, deadline: Date.now() + sec * 1000 };
  return { admin: await isAdmin(), elevated: how.elevated, task: publicTask() };
}

async function cancel() {
  const how = await runShutdown(['-a']);
  task = null;
  return { admin: await isAdmin(), elevated: how.elevated, task: null };
}

/* ---------------- 清理 ---------------- */

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      out[index] = await fn(items[index], index);
    }
  });
  await Promise.all(runners);
  return out;
}

/** 遍历目录，返回文件清单（含大小）与目录清单；符号链接跳过，读取失败计数不中断。 */
async function collect(root) {
  const files = [];
  const dirs = [];
  let failed = 0;
  const stack = [root];
  const seen = new Set();

  while (stack.length) {
    const dir = stack.pop();
    if (seen.has(dir)) continue;
    seen.add(dir);
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      failed += 1;
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        dirs.push(full);
        stack.push(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  }

  const sizes = await mapLimit(files, 64, async (file) => {
    try {
      const st = await fsp.stat(file);
      return st.size;
    } catch {
      return -1;
    }
  });

  let bytes = 0;
  let counted = 0;
  const targets = [];
  sizes.forEach((size, index) => {
    if (size < 0) {
      failed += 1;
      return;
    }
    bytes += size;
    counted += 1;
    targets.push({ file: files[index], size });
  });

  return { root, bytes, files: counted, failed, targets, dirs };
}

function summarize(result) {
  return {
    path: result.root,
    bytes: result.bytes,
    files: result.files,
    failed: result.failed
  };
}

async function removeTree(result) {
  let freed = 0;
  let deleted = 0;
  let failed = 0;

  const targets = result.targets;
  for (let i = 0; i < targets.length; i += 128) {
    const batch = targets.slice(i, i + 128);
    await Promise.all(batch.map(async (item) => {
      try {
        await fsp.unlink(item.file);
        freed += item.size;
        deleted += 1;
      } catch {
        failed += 1;
      }
    }));
  }

  // 目录按深度从深到浅分层删：同层可并发，跨层必须等上一层删完，否则父目录报 ENOTEMPTY
  const levels = new Map();
  result.dirs.forEach((dir) => {
    const depth = dir.split(path.sep).length;
    if (!levels.has(depth)) levels.set(depth, []);
    levels.get(depth).push(dir);
  });
  const depths = [...levels.keys()].sort((a, b) => b - a);
  for (const depth of depths) {
    const batch = levels.get(depth);
    await Promise.all(batch.map(async (dir) => {
      try { await fsp.rmdir(dir); } catch { /* 非空或占用，忽略 */ }
    }));
  }

  return { freed, deleted, failed };
}

async function queryRecycle() {
  const cmd = '$s = New-Object -ComObject Shell.Application; ' +
    '$items = $s.NameSpace(10).Items(); $n = 0; $b = 0; ' +
    'foreach ($i in $items) { $n++; $b += $i.Size }; "$n|$b"';
  const res = await ps(cmd, { timeout: 20000 });
  if (res.code !== 0) return { count: 0, bytes: 0, error: (res.err || '').trim() || '无法读取回收站' };
  const [count, bytes] = String(res.out).trim().split('|').map((v) => Number(v) || 0);
  return { count, bytes };
}

async function emptyRecycle() {
  // 只用 Clear-RecycleBin（Win10+）：Shell.Application 的 InvokeVerb("delete") 会弹系统确认框，
  // 在后台进程里没人点，PowerShell 会一直挂着。
  const res = await ps('Clear-RecycleBin -Force -Confirm:$false -ErrorAction Stop; "ok"', { timeout: 60000 });
  if (res.code !== 0) throw new Error((res.err || '').trim() || '清空回收站失败');
  return 'ok';
}

async function scan({ items = [] } = {}) {
  const admin = await isAdmin();
  const result = { admin, items: {} };
  if (items.includes('userTmp')) {
    result.items.userTmp = summarize(await collect(os.tmpdir()));
  }
  if (items.includes('sysTmp')) {
    result.items.sysTmp = summarize(await collect(SYS_TEMP));
  }
  if (items.includes('recycle')) {
    result.items.recycle = await queryRecycle();
  }
  return result;
}

async function clean({ items = [] } = {}) {
  const admin = await isAdmin();
  const result = { admin, freed: 0, deleted: 0, failed: 0, skipped: [], items: {} };

  if (items.includes('userTmp')) {
    const tree = await collect(os.tmpdir());
    const removed = await removeTree(tree);
    result.freed += removed.freed;
    result.deleted += removed.deleted;
    result.failed += removed.failed;
    result.items.userTmp = { bytes: tree.bytes, freed: removed.freed, deleted: removed.deleted, failed: removed.failed };
  }

  if (items.includes('sysTmp')) {
    if (!admin) {
      result.skipped.push({ key: 'sysTmp', reason: '需要管理员权限' });
    } else {
      const tree = await collect(SYS_TEMP);
      const removed = await removeTree(tree);
      result.freed += removed.freed;
      result.deleted += removed.deleted;
      result.failed += removed.failed;
      result.items.sysTmp = { bytes: tree.bytes, freed: removed.freed, deleted: removed.deleted, failed: removed.failed };
    }
  }

  if (items.includes('recycle')) {
    const before = await queryRecycle();
    if (!before.count) {
      // 回收站为空时 Clear-RecycleBin 会报「系统找不到指定的文件」，直接跳过
      result.items.recycle = { count: 0, bytes: 0, result: 'empty' };
    } else {
      // 以清空后的项目数为准判断成功：Clear-RecycleBin 在部分驱动器上会抛无意义的「找不到文件」
      let failure = '';
      try {
        await emptyRecycle();
      } catch (err) {
        failure = err.message;
      }
      const after = await queryRecycle();
      if (after.count > 0) {
        throw new Error(`回收站清空失败${failure ? '：' + failure : '，仍有项目未删除'}`);
      }
      result.freed += before.bytes;
      result.deleted += before.count;
      result.items.recycle = { count: before.count, bytes: before.bytes, result: failure || 'ok' };
    }
  }

  return result;
}

module.exports = {
  status, schedule, cancel, scan, clean, isAdmin, MAX_SECONDS,
  // 供本地验证用：目录统计与删除（不对外暴露 IPC）
  _collect: collect,
  _removeTree: removeTree
};
