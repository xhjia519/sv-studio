'use strict';

/**
 * 视频压缩内核（由 D:\projects\video_zipper 的 Python 实现原生移植）：
 * ffprobe 探测 → 码率/格式策略 → ffmpeg 编码 → 全片解码校验 → 队列调度。
 * 不依赖 Python / PySide6；只依赖 ffmpeg / ffprobe（PATH 或配置目录）。
 */

const fs = require('fs');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const VIDEO_EXTS = new Set([
  '.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.ts', '.m2ts', '.mts',
  '.webm', '.m4v', '.mpg', '.mpeg', '.rmvb', '.3gp', '.vob', '.ogv'
]);
const TEMP_MARKERS = ['.tmp', '.part', '.crdownload', '.download', '.!qb', '!qb', '.aria2'];
const OUTPUT_SUFFIX = '_compressed';
const INTERMEDIATE_CODECS = new Set([
  'prores', 'dnxhd', 'dnxhr', 'cfhd', 'hq', 'hap', 'rawvideo', 'ffv1', 'utvideo'
]);
const MP4_BAD_SUBTITLES = new Set(['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub']);
const MIN_OUTPUT_BYTES = 1024 * 1024;

const PROFILES = {
  compat: { key: 'compat', label: '高兼容 · x264 CRF17', encoder: 'libx264', crf: 17, preset: 'slow', hardware: false, tenBit: false },
  balanced: { key: 'balanced', label: '均衡 · x265 CRF20', encoder: 'libx265', crf: 20, preset: 'slow', hardware: false, tenBit: false },
  extreme: { key: 'extreme', label: '极限 · x265 10bit CRF22', encoder: 'libx265', crf: 22, preset: 'veryslow', hardware: false, tenBit: true },
  gpu: { key: 'gpu', label: '硬件加速 · HEVC NVENC', encoder: 'hevc_nvenc', crf: 22, preset: 'p7', hardware: true, tenBit: false }
};
const PROFILE_ORDER = ['compat', 'balanced', 'extreme', 'gpu'];
const GPU_CANDIDATES = [
  { encoder: 'hevc_nvenc', label: 'NVIDIA NVENC' },
  { encoder: 'hevc_qsv', label: 'Intel QuickSync' },
  { encoder: 'hevc_amf', label: 'AMD AMF' }
];

const STATES = ['pending', 'probing', 'queued', 'encoding', 'verifying', 'done', 'skipped', 'failed'];
const STATE_LABELS = {
  pending: '待处理', probing: '探测中', queued: '排队中', encoding: '编码中',
  verifying: '校验中', done: '已完成', skipped: '已跳过', failed: '失败'
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function longPath(input) {
  let text = String(input || '');
  if (process.platform === 'win32') {
    text = path.resolve(text);
    if (text.length >= 240 && !text.startsWith('\\\\?\\')) return `\\\\?\\${text}`;
  }
  return text;
}

function findInPath(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exe);
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* 不在该目录 */ }
  }
  return '';
}

function resolveTool(name, configuredDir = '', appDir = '') {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [];
  if (configuredDir) {
    const base = String(configuredDir).trim();
    candidates.push(path.join(base, exe), path.join(base, name), path.join(base, 'bin', exe));
  }
  if (appDir) {
    candidates.push(path.join(appDir, exe), path.join(appDir, 'bin', exe));
    candidates.push(path.join(appDir, 'resources', 'bin', exe));
  }
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'bin', exe));
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* 继续找 */ }
  }
  return findInPath(name);
}

/** 收集子进程输出，带超时与缓冲区上限；编码进程不用它（progress 要实时读）。 */
function runBuffered(cmd, args, { timeout = 90000, maxBuffer = 32 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err.message || err) });
      return;
    }
    const out = [];
    const errs = [];
    let outLen = 0;
    let errLen = 0;
    let done = false;
    const timer = setTimeout(() => {
      try { killTree(child.pid); } catch { /* ignore */ }
    }, timeout);
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout: out.join(''), stderr: errs.join('') });
    };
    child.stdout.on('data', (chunk) => {
      outLen += chunk.length;
      if (outLen <= maxBuffer) out.push(chunk.toString('utf8'));
    });
    child.stderr.on('data', (chunk) => {
      errLen += chunk.length;
      if (errLen <= maxBuffer) errs.push(chunk.toString('utf8'));
    });
    child.on('error', (err) => finish(-1, String(err.message || err)));
    child.on('close', (code) => finish(typeof code === 'number' ? code : -1));
  });
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      execFile('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true }, () => {});
    } catch { /* ignore */ }
  } else {
    try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
  }
}

function toFloat(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toInt(value, fallback = 0) {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function parseFps(value) {
  const text = String(value || '');
  if (!text || text === '0/0' || text === 'N/A') return 0;
  if (text.includes('/')) {
    const [num, den] = text.split('/');
    const d = toFloat(den);
    return d ? toFloat(num) / d : 0;
  }
  return toFloat(text);
}

function fractionTo10000(value) {
  const text = String(value || '');
  if (!text) return '';
  if (text.includes('/')) {
    const [num, den] = text.split('/');
    const d = toFloat(den);
    return d ? String(Math.round((toFloat(num) / d) * 10000)) : '';
  }
  return String(Math.round(toFloat(text) * 10000));
}

function parseMediaInfo(raw) {
  const streams = Array.isArray(raw.streams) ? raw.streams : [];
  const fmt = raw.format && typeof raw.format === 'object' ? raw.format : {};
  const video = streams.find((s) => s && s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  if (!video) throw new Error('未找到视频流（可能不是视频或文件损坏）');

  const info = {
    durationS: toFloat(fmt.duration) || toFloat(video.duration),
    width: toInt(video.width),
    height: toInt(video.height),
    videoCodec: String(video.codec_name || ''),
    pixFmt: String(video.pix_fmt || ''),
    videoBitrate: toInt(video.bit_rate),
    formatBitrate: toInt(fmt.bit_rate),
    fps: parseFps(video.avg_frame_rate || video.r_frame_rate),
    hdr: false,
    colorPrimaries: String(video.color_primaries || ''),
    colorTransfer: String(video.color_transfer || ''),
    colorSpace: String(video.color_space || ''),
    masteringDisplay: '',
    maxCll: '',
    dolbyVision: false,
    audioCodecs: streams.filter((s) => s && s.codec_type === 'audio').map((s) => String(s.codec_name || '')),
    subtitleCodecs: streams.filter((s) => s && s.codec_type === 'subtitle').map((s) => String(s.codec_name || '')),
    chapters: Array.isArray(raw.chapters) ? raw.chapters.length : 0,
    container: String(fmt.format_name || '')
  };
  info.hdr = info.colorTransfer === 'smpte2084' || info.colorTransfer === 'arib-std-b67';

  const tag = String(video.codec_tag_string || '').toLowerCase();
  if (['dvh1', 'dvhe', 'dva1', 'dvav'].includes(tag) || /dolby vision/i.test(String(video.profile || ''))) {
    info.dolbyVision = true;
  }
  for (const side of video.side_data_list || []) {
    const kind = String(side.side_data_type || '');
    if (/mastering display/i.test(kind)) {
      const keys = ['green_x', 'green_y', 'blue_x', 'blue_y', 'red_x', 'red_y', 'white_point_x', 'white_point_y', 'min_luminance', 'max_luminance'];
      if (keys.every((k) => side[k] !== undefined)) {
        const point = (x, y) => `(${fractionTo10000(side[x])},${fractionTo10000(side[y])})`;
        info.masteringDisplay =
          `G${point('green_x', 'green_y')}B${point('blue_x', 'blue_y')}` +
          `R${point('red_x', 'red_y')}WP${point('white_point_x', 'white_point_y')}` +
          `L(${toInt(side.max_luminance)},${toInt(side.min_luminance)})`;
      }
    } else if (/content light/i.test(kind)) {
      if (side.max_content !== undefined) info.maxCll = `${toInt(side.max_content)},${toInt(side.max_average)}`;
    } else if (/dovi|dolby vision/i.test(kind)) {
      info.dolbyVision = true;
    }
  }
  if (info.hdr && info.colorPrimaries !== 'bt2020' && info.colorPrimaries !== 'bt2020nc') {
    info.colorPrimaries = info.colorPrimaries || 'bt2020nc';
  }
  return info;
}

async function probeMedia(ffprobe, filePath, timeout = 90000) {
  const res = await runBuffered(ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams',
    '-show_chapters', longPath(filePath)
  ], { timeout });
  if (res.code !== 0) throw new Error(res.stderr.trim().split(/\r?\n/).filter(Boolean).pop() || `ffprobe 退出码 ${res.code}`);
  let raw;
  try { raw = JSON.parse(res.stdout || '{}'); } catch { throw new Error('ffprobe 输出不是合法 JSON'); }
  return parseMediaInfo(raw);
}

function lowBitrateReason(info) {
  const bitrate = info.videoBitrate || info.formatBitrate;
  if (!bitrate) return '';
  const limit = info.height >= 1800 ? 6000000 : 2000000;
  return bitrate < limit
    ? `视频码率仅 ${(bitrate / 1000000).toFixed(1)} Mb/s，压缩收益低，已按设置跳过`
    : '';
}

function isIntermediate(info) {
  return INTERMEDIATE_CODECS.has(String(info.videoCodec || '').toLowerCase());
}

function chooseContainer(info, cfg) {
  const container = String(cfg.container || 'mkv').toLowerCase();
  if (container === 'mp4') {
    if ((info.subtitleCodecs || []).some((c) => MP4_BAD_SUBTITLES.has(c))) {
      return { ext: 'mkv', warning: 'PGS/DVD 字幕无法装入 MP4，已自动改用 MKV' };
    }
    return { ext: 'mp4', warning: '' };
  }
  return { ext: 'mkv', warning: '' };
}

function outputRootFor(root, cfg) {
  if (String(cfg.outputMode || 'auto') === 'custom' && String(cfg.outputDir || '').trim()) {
    return path.resolve(String(cfg.outputDir).trim());
  }
  const abs = path.resolve(root);
  return path.join(path.dirname(abs), `${path.basename(abs)}_Compressed`);
}

function outputPathFor(task, outputRoot, ext) {
  const relDir = path.dirname(task.rel || '');
  const targetDir = relDir && relDir !== '.' ? path.join(outputRoot, relDir) : outputRoot;
  const stem = path.basename(task.src, path.extname(task.src));
  return path.join(targetDir, `${stem}_compressed.${ext}`);
}

function pixFmtFor(profile, info) {
  if (profile.encoder !== 'libx265') return 'yuv420p';
  if (profile.tenBit || info.hdr || String(info.pixFmt || '').includes('10')) return 'yuv420p10le';
  return 'yuv420p';
}

function buildArgs(ffmpeg, task, profile, outPath, cfg) {
  const info = task.info || {};
  const isMp4 = path.extname(outPath).toLowerCase() === '.mp4';
  const args = [
    ffmpeg, '-y', '-hide_banner', '-i', longPath(task.src),
    '-map', '0:v:0', '-map', '0:a?', '-map', '0:s?'
  ];
  const x265 = ['log-level=error'];

  if (profile.hardware) {
    const enc = profile.encoder;
    if (enc.endsWith('_nvenc')) {
      args.push('-c:v', enc, '-rc', 'vbr', '-cq', String(profile.crf), '-preset', profile.preset, '-tune', 'hq');
    } else if (enc.endsWith('_qsv')) {
      args.push('-c:v', enc, '-global_quality', String(profile.crf), '-preset', 'medium');
    } else if (enc.endsWith('_amf')) {
      args.push('-c:v', enc, '-rc', 'cqp', '-qp_i', String(profile.crf), '-qp_p', String(profile.crf + 2), '-quality', 'quality');
    } else {
      args.push('-c:v', enc, '-cq', String(profile.crf), '-preset', profile.preset);
    }
  } else {
    args.push('-c:v', profile.encoder, '-crf', String(profile.crf), '-preset', profile.preset);
  }
  args.push('-pix_fmt', pixFmtFor(profile, info));

  if (info.hdr && !profile.hardware) {
    const primaries = info.colorPrimaries || 'bt2020nc';
    const transfer = info.colorTransfer || 'smpte2084';
    const space = info.colorSpace || 'bt2020nc';
    args.push('-color_primaries', primaries, '-color_trc', transfer, '-colorspace', space);
    x265.push(`colorprim=${primaries}`, `transfer=${transfer}`, `colormatrix=${space}`);
    if (info.masteringDisplay) x265.push(`master-display=${info.masteringDisplay}`);
    if (info.maxCll) x265.push(`max-cll=${info.maxCll}`);
  }
  if (profile.encoder === 'libx265') args.push('-x265-params', x265.join(':'));

  const pcm = (info.audioCodecs || []).some((c) => String(c).startsWith('pcm_') || String(c).startsWith('lpcm'));
  if (cfg.transcodePcmAudio && pcm) args.push('-c:a', 'aac', '-b:a', '256k');
  else args.push('-c:a', 'copy');

  args.push('-c:s', (info.subtitleCodecs || []).length ? (isMp4 ? 'mov_text' : 'copy') : 'copy');
  args.push('-max_muxing_queue_size', '1024');
  if (isMp4) args.push('-movflags', '+faststart');
  args.push('-progress', 'pipe:1', '-nostats', longPath(outPath));
  return args;
}

/** 执行编码；token.aborted 置位时杀掉整个进程树。 */
function runEncode(ffmpeg, args, durationS, token, onProgress) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(ffmpeg, args.slice(1), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ ok: false, cancelled: false, message: `无法启动 ffmpeg：${err.message || err}`, stderrTail: '' });
      return;
    }
    token.child = child;
    const stderrLines = [];
    child.stderr.on('data', (chunk) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        stderrLines.push(line.trim());
        if (stderrLines.length > 50) stderrLines.shift();
      }
    });

    const durationUs = Math.max(0, toFloat(durationS)) * 1000000;
    let progress = 0;
    let speed = 0;
    let cancelled = false;
    let buffer = '';

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (token.aborted) { cancelled = true; continue; }
        const eq = line.indexOf('=');
        if (eq < 0) continue;
        const key = line.slice(0, eq).trim();
        const value = line.slice(eq + 1).trim();
        if (key === 'out_time_us' || key === 'out_time_ms') {
          const current = toFloat(value);
          if (durationUs > 0 && current >= 0) {
            progress = Math.max(progress, Math.min(99, (current / durationUs) * 100));
            onProgress(progress, speed);
          }
        } else if (key === 'speed') {
          speed = toFloat(String(value).replace(/x$/i, ''));
        } else if (key === 'progress' && value === 'end') {
          progress = 100;
          onProgress(100, speed);
        }
      }
    });

    child.on('error', (err) => {
      token.child = null;
      resolve({ ok: false, cancelled: false, message: `无法启动 ffmpeg：${err.message || err}`, stderrTail: stderrLines.join('\n') });
    });
    child.on('close', (code) => {
      token.child = null;
      const tail = stderrLines.join('\n');
      if (cancelled || token.aborted) {
        resolve({ ok: false, cancelled: true, message: '已取消', stderrTail: tail });
        return;
      }
      if (typeof code === 'number' && code !== 0) {
        resolve({ ok: false, cancelled: false, message: tail.split(/\r?\n/).filter(Boolean).pop() || `ffmpeg 退出码 ${code}`, stderrTail: tail });
        return;
      }
      onProgress(100, speed);
      resolve({ ok: true, cancelled: false, message: '', stderrTail: tail });
    });
  });
}

function filterPathForLavfi(filePath) {
  return filePath.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

async function vmafScore(jsonPath) {
  try {
    const data = JSON.parse(await fsp.readFile(jsonPath, 'utf8'));
    return toFloat(data.pooled_metrics && data.pooled_metrics.vmaf && data.pooled_metrics.vmaf.mean, NaN);
  } catch { return NaN; }
}

async function sampleVmaf(ffmpeg, src, outPath, durationS) {
  if (!(durationS > 0)) return { ok: true, detail: '时长未知，跳过 VMAF 抽检' };
  const len = Math.min(6, Math.max(2, durationS / 4));
  const points = durationS <= len * 2 ? [0] : [durationS * 0.2, durationS * 0.5, durationS * 0.8];
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'xmax-vmaf-'));
  const scores = [];
  try {
    for (const point of points) {
      const logFile = path.join(dir, `vmaf-${scores.length}.json`);
      const res = await runBuffered(ffmpeg, [
        '-v', 'error', '-ss', point.toFixed(3), '-t', len.toFixed(3), '-i', longPath(src),
        '-ss', point.toFixed(3), '-t', len.toFixed(3), '-i', longPath(outPath),
        '-lavfi', `[0:v][1:v]libvmaf=log_path='${filterPathForLavfi(logFile)}':log_fmt=json`,
        '-f', 'null', '-'
      ], { timeout: 600000, maxBuffer: 4 * 1024 * 1024 });
      const score = await vmafScore(logFile);
      if (res.code !== 0 && !Number.isFinite(score)) {
        if (/no such filter|unable to parse/i.test(res.stderr)) return { ok: true, detail: '当前 ffmpeg 未提供 libvmaf，已跳过' };
        return { ok: false, detail: `VMAF 抽检失败：${res.stderr.trim().split(/\r?\n/).pop() || '未知错误'}` };
      }
      if (Number.isFinite(score)) scores.push(score);
    }
    if (!scores.length) return { ok: true, detail: '' };
    const lowest = Math.min(...scores);
    const detail = `VMAF 抽检 ${scores.map((s) => s.toFixed(1)).join('、')}`;
    return lowest < 95 ? { ok: false, detail: `${detail}（低于 95）` } : { ok: true, detail };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function verifyOutput(ffmpeg, ffprobe, srcInfo, outPath, cfg) {
  try {
    const st = await fsp.stat(outPath);
    if (st.size < MIN_OUTPUT_BYTES) return { ok: false, reason: '输出文件异常偏小' };
  } catch { return { ok: false, reason: '输出文件不存在' }; }

  let outInfo;
  try { outInfo = await probeMedia(ffprobe, outPath, 60000); }
  catch (err) { return { ok: false, reason: `输出无法解析：${err.message}` }; }
  if (srcInfo.durationS > 0 && outInfo.durationS > 0) {
    const diff = Math.abs(srcInfo.durationS - outInfo.durationS);
    if (diff > 0.5) {
      return { ok: false, reason: `时长不一致：源 ${srcInfo.durationS.toFixed(2)}s / 输出 ${outInfo.durationS.toFixed(2)}s` };
    }
  }
  const decode = await runBuffered(ffmpeg, ['-v', 'error', '-nostdin', '-i', longPath(outPath), '-f', 'null', '-'], {
    timeout: 600000, maxBuffer: 4 * 1024 * 1024
  });
  const detail = decode.stderr.trim();
  if (decode.code !== 0 || detail) return { ok: false, reason: `全片解码校验失败：${detail.split(/\r?\n/)[0] || `退出码 ${decode.code}`}` };
  if (cfg.verifyVmaf) {
    const vmaf = await sampleVmaf(ffmpeg, srcInfo.src || srcInfo.sourcePath || '', outPath, srcInfo.durationS);
    if (!vmaf.ok) return { ok: false, reason: vmaf.detail };
    if (vmaf.detail) return { ok: true, detail: vmaf.detail };
  }
  return { ok: true, detail: '' };
}

async function detectGpuEncoder(ffmpeg) {
  for (const { encoder, label } of GPU_CANDIDATES) {
    const res = await runBuffered(ffmpeg, [
      '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=256x144:rate=1',
      '-frames:v', '1', '-c:v', encoder, '-f', 'null', '-'
    ], { timeout: 20000, maxBuffer: 1024 * 1024 });
    if (res.code === 0) return { encoder, label };
  }
  return { encoder: '', label: '未检测到' };
}

async function scanFolder(root, thresholdMb, recursive = true) {
  const rootAbs = path.resolve(String(root || ''));
  let st;
  try { st = await fsp.stat(rootAbs); } catch { throw new Error(`目录不存在：${rootAbs}`); }
  if (!st.isDirectory()) throw new Error(`不是目录：${rootAbs}`);

  const threshold = Math.max(0, Number(thresholdMb) || 0) * 1024 * 1024;
  const excluded = new Set([path.join(rootAbs, '_originals').toLowerCase()]);
  const tasks = [];

  async function walk(dir) {
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      try {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!recursive || excluded.has(full.toLowerCase())) continue;
          await walk(full);
          continue;
        }
        if (!entry.isFile()) continue;
        const name = entry.name;
        const ext = path.extname(name).toLowerCase();
        if (!VIDEO_EXTS.has(ext)) continue;
        if (name.startsWith('.') || TEMP_MARKERS.some((m) => name.toLowerCase().endsWith(m))) continue;
        if (path.basename(name, ext).toLowerCase().endsWith(OUTPUT_SUFFIX)) continue;
        const fileStat = await fsp.stat(full);
        if (fileStat.size < threshold) continue;
        tasks.push({
          key: full.toLowerCase(),
          src: full,
          rel: path.relative(rootAbs, full),
          root: rootAbs,
          size: fileStat.size,
          name,
          selected: true,
          info: null,
          state: 'pending',
          progress: 0,
          speed: 0,
          etaS: null,
          message: '',
          outPath: '',
          resultSize: 0,
          retries: 0,
          stderrTail: ''
        });
      } catch { /* 单个文件读不到就跳过 */ }
    }
  }
  await walk(rootAbs);
  return tasks;
}

class VzipScheduler {
  constructor(opts = {}) {
    this.getConfig = opts.getConfig || (() => ({}));
    this.ffmpeg = opts.ffmpeg || '';
    this.ffprobe = opts.ffprobe || '';
    this.userDataDir = opts.userDataDir || '';
    this.trash = opts.trash || (async () => false);
    this.onTask = opts.onTask || (() => {});
    this.onLog = opts.onLog || (() => {});
    this.onFinished = opts.onFinished || (() => {});
    // 可替换的后端钩子（测试用，默认走真实 ffmpeg/ffprobe）
    this._probe = opts.probeMedia || probeMedia;
    this._runEncode = opts.runEncode || runEncode;
    this._verify = opts.verifyOutput || verifyOutput;
    this.gpuEncoder = '';

    this.tasks = [];
    this.root = '';
    this.outputRoot = '';
    this.queue = [];
    this.workers = 0;
    this.running = false;
    this.paused = false;
    this.stopToken = { aborted: false, child: null };
    this.jobs = this._loadJobs();
  }

  get activeCount() { return this.workers; }

  setTools(ffmpeg, ffprobe) {
    this.ffmpeg = ffmpeg;
    this.ffprobe = ffprobe;
  }

  setGpuEncoder(encoder) { this.gpuEncoder = encoder || ''; }

  invalidate(task) {
    delete this.jobs[task.key];
    this._persist();
  }

  start(tasks, root) {
    if (this.running) return false;
    const selected = (tasks || []).filter((t) => t.selected && t.state === 'pending');
    if (!selected.length) return false;
    this.tasks = tasks;
    this.root = path.resolve(root);
    this.outputRoot = outputRootFor(this.root, this.getConfig());
    for (const task of selected) {
      Object.assign(task, {
        progress: 0, speed: 0, etaS: null, retries: 0, resultSize: 0,
        message: '', stderrTail: '', outPath: '', state: 'pending'
      });
    }
    const cfg = this.getConfig();
    const profile = PROFILES[cfg.profile] || PROFILES.balanced;
    const key = profile.hardware ? 'maxConcurrencyGpu' : 'maxConcurrencyCpu';
    const concurrency = Math.max(1, Math.min(selected.length, Math.max(1, Number(cfg[key]) || 1)));
    this.queue = [...selected];
    this.stopToken = { aborted: false, child: null };
    this.paused = false;
    this.running = true;
    this.workers = 0;
    for (let i = 0; i < concurrency; i++) {
      this.workers += 1;
      this._worker().catch(() => {}).then(() => this._onWorkerExit());
    }
    this._log(`开始压缩：${selected.length} 个任务，并发 ${concurrency}`);
    return true;
  }

  pause() {
    if (!this.running) return false;
    this.paused = true;
    this._log('已暂停队列，正在编码的任务会继续完成当前文件');
    return true;
  }

  resume() {
    if (!this.running) return false;
    this.paused = false;
    this._log('继续处理队列');
    return true;
  }

  stop() {
    if (!this.running) return false;
    this.stopToken.aborted = true;
    this.paused = false;
    const pending = this.queue.splice(0, this.queue.length);
    for (const task of pending) {
      if (task.state === 'queued') {
        task.state = 'pending';
        task.message = '已停止';
        this._emit(task);
      }
    }
    if (this.stopToken.child) killTree(this.stopToken.child.pid);
    this._log('正在停止：等待 ffmpeg 退出');
    return true;
  }

  async _worker() {
    while (!this.stopToken.aborted) {
      if (this.paused) { await sleep(150); continue; }
      const task = this.queue.shift();
      if (!task) return;
      await this._process(task);
    }
  }

  _onWorkerExit() {
    this.workers -= 1;
    if (this.workers > 0) return;
    this.running = false;
    this.paused = false;
    this._persist();
    const summary = this._summary();
    this._log(
      `全部任务结束：成功 ${summary.done}，失败 ${summary.failed}，跳过 ${summary.skipped}，` +
      `节省 ${(summary.saved / 1048576).toFixed(1)} MB`
    );
    this.onFinished(summary);
  }

  async _process(task) {
    const cfg = this.getConfig();
    try {
      this._setState(task, 'probing');
      if (!task.info) task.info = await this._probe(this.ffprobe, task.src);
      const sourceInfo = { ...task.info, src: task.src, sourcePath: task.src };
      task.info = sourceInfo;

      const skipReason = this._skipReason(task, cfg);
      if (skipReason) return this._skip(task, skipReason);

      const chosen = chooseContainer(task.info, cfg);
      const outPath = outputPathFor(task, this.outputRoot, chosen.ext);
      task.outPath = outPath;
      let note = chosen.warning;

      if (this._jobDone(task, outPath)) {
        task.resultSize = (await fsp.stat(outPath)).size;
        task.progress = 100;
        task.message = '历史任务已完成，跳过';
        task.state = 'done';
        this._emit(task);
        return;
      }

      const free = await this._freeSpace(outPath);
      if (free !== null) {
        const need = Math.max(0, task.info.durationS * (task.info.videoBitrate || task.info.formatBitrate) / 8 * 0.6, MIN_OUTPUT_BYTES) * 1.1;
        if (free < need) {
          task.state = 'pending';
          task.message = `磁盘剩余空间不足（需约 ${(need / 1073741824).toFixed(1)} GB），队列已暂停`;
          this._emit(task);
          this.queue.unshift(task);
          this.paused = true;
          this._log(task.message);
          return;
        }
      }
      if (await this._locked(task.src)) return this._skip(task, '源文件被占用（播放器/同步工具），已跳过');

      const effective = this._effectiveProfile(cfg, task);
      const profile = effective.profile;
      note = [note, effective.note].filter(Boolean).join('；');

      let attempt = 0;
      for (;;) {
        if (this.stopToken.aborted) {
          task.state = 'pending';
          task.message = '已停止';
          this._emit(task);
          return;
        }
        await fsp.mkdir(path.dirname(outPath), { recursive: true });
        Object.assign(task, { progress: 0, speed: 0, etaS: null, stdoutTail: '' });
        this._setState(task, 'encoding');
        // 共用同一个 token：stop() 置 aborted 并杀掉 token.child（runEncode 会填进去）
        const token = this.stopToken;
        let lastEmit = 0;
        const args = buildArgs(this.ffmpeg, task, profile, outPath, cfg);
        this._log(`开始编码：${task.name}（${profile.label}）`);
        const result = await this._runEncode(this.ffmpeg, args, task.info.durationS, token, (pct, speed) => {
          task.progress = pct;
          task.speed = speed;
          if (speed > 0 && task.info.durationS > 0) {
            task.etaS = Math.max(0, (task.info.durationS * (1 - pct / 100)) / speed);
          }
          const now = Date.now();
          if (now - lastEmit > 150 || pct >= 100) {
            lastEmit = now;
            this._emit(task);
          }
        });
        task.stderrTail = result.stderrTail;
        if (result.cancelled || this.stopToken.aborted) {
          task.state = 'pending';
          task.progress = 0;
          task.message = '已停止';
          this._emit(task);
          return;
        }

        let reason = result.ok ? '' : result.message;
        if (result.ok) {
          this._setState(task, 'verifying');
          const verdict = await this._verify(this.ffmpeg, this.ffprobe, task.info, outPath, cfg);
          if (verdict.ok) {
            task.resultSize = (await fsp.stat(outPath)).size;
            task.progress = 100;
            task.speed = 0;
            task.etaS = 0;
            if (task.resultSize >= task.size) {
              const suffix = '压缩后未变小，原文件已保留';
              task.message = [note, suffix].filter(Boolean).join('；');
            } else {
              task.message = [note, verdict.detail].filter(Boolean).join('；');
            }
            this._setState(task, 'done');
            this._log(`完成：${task.name} ${(task.size / 1048576).toFixed(1)} MB → ${(task.resultSize / 1048576).toFixed(1)} MB`);
            await this._originalAction(task, cfg);
            return;
          }
          reason = verdict.reason;
        }
        if (attempt < 1 && !this.stopToken.aborted) {
          attempt += 1;
          task.retries += 1;
          task.progress = 0;
          task.state = 'pending';
          task.message = `失败重试（${attempt}/1）：${reason}`;
          this._emit(task);
          this._log(task.message);
          continue;
        }
        task.message = reason;
        this._setState(task, 'failed');
        this._log(`失败：${task.name} - ${reason}`);
        return;
      }
    } catch (err) {
      task.message = err && err.message ? err.message : String(err);
      this._setState(task, 'failed');
      this._log(`异常：${task.name} - ${task.message}`);
    }
  }

  _effectiveProfile(cfg, task) {
    const target = PROFILES[cfg.profile] || PROFILES.balanced;
    if (!target.hardware) return { profile: target, note: '' };
    if (!cfg.useGpu) return { profile: PROFILES.balanced, note: '未启用 GPU，已回退均衡 CPU 档' };
    if (!this.gpuEncoder) return { profile: PROFILES.balanced, note: '未检测到可用硬件编码器，已回退均衡 CPU 档' };
    if (task.info && task.info.hdr) return { profile: PROFILES.balanced, note: '硬件档无法保留 HDR 元数据，已回退均衡 CPU 档' };
    return { profile: { ...target, encoder: this.gpuEncoder }, note: '' };
  }

  _skipReason(task, cfg) {
    const info = task.info;
    if (!info) return '';
    if (info.dolbyVision) return '杜比视界片源，重编码可能丢失 DV 层导致偏色，已跳过';
    if (isIntermediate(info)) return '剪辑中间格式（ProRes/DNxHR 等），压缩可能影响后续剪辑，已跳过';
    if (cfg.skipLowBitrate) return lowBitrateReason(info);
    return '';
  }

  async _freeSpace(outPath) {
    let dir = path.dirname(outPath);
    while (dir && dir !== path.dirname(dir)) {
      try { return (await fsp.statfs(dir)).free; } catch { dir = path.dirname(dir); }
    }
    return null;
  }

  async _locked(filePath) {
    let handle;
    try { handle = await fsp.open(filePath, 'r+'); }
    catch { return true; }
    await handle.close().catch(() => {});
    return false;
  }

  _jobDone(task, outPath) {
    const record = this.jobs[task.key];
    if (!record || record.state !== 'done') return false;
    try {
      const st = fs.statSync(outPath);
      return st.size >= MIN_OUTPUT_BYTES && st.size === Number(record.size || 0);
    } catch { return false; }
  }

  async _originalAction(task, cfg) {
    if (task.resultSize >= task.size) return;
    const action = String(cfg.originalAction || 'keep');
    if (action === 'keep') return;
    try {
      if (action === 'backup') {
        const dest = path.join(this.root, '_originals', task.rel);
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        let final = dest;
        if (fs.existsSync(final)) {
          const ext = path.extname(dest);
          final = path.join(path.dirname(dest), `${path.basename(dest, ext)}_${Date.now()}${ext}`);
        }
        await fsp.rename(task.src, final);
        this._log(`原文件已移至备份目录：${final}`);
      } else if (action === 'trash') {
        const ok = await this.trash(task.src);
        this._log(ok ? `原文件已移入回收站：${task.name}` : '原文件移入回收站失败，仍保留在原地');
      }
    } catch (err) {
      this._log(`原文件处置失败（仍保留）：${err && err.message ? err.message : err}`);
    }
  }

  _skip(task, reason) {
    task.message = reason;
    this._setState(task, 'skipped');
    this._log(`跳过：${task.name} - ${reason}`);
  }

  _setState(task, state) {
    task.state = state;
    if (['done', 'failed', 'skipped'].includes(state)) this._persist();
    this._emit(task);
  }

  _emit(task) {
    try { this.onTask(this._serialize(task)); } catch { /* 事件不影响队列 */ }
  }

  _serialize(task) {
    return {
      key: task.key, src: task.src, name: task.name, rel: task.rel, size: task.size,
      info: task.info, state: task.state, stateLabel: STATE_LABELS[task.state] || task.state,
      progress: task.progress, speed: task.speed, etaS: task.etaS, message: task.message,
      outPath: task.outPath, resultSize: task.resultSize, retries: task.retries, selected: task.selected
    };
  }

  _log(message) {
    try { this.onLog(String(message)); } catch { /* ignore */ }
  }

  _summary() {
    const done = this.tasks.filter((t) => t.state === 'done' && t.resultSize);
    const before = done.reduce((n, t) => n + t.size, 0);
    const after = done.reduce((n, t) => n + t.resultSize, 0);
    return {
      total: this.tasks.length,
      done: done.length,
      failed: this.tasks.filter((t) => t.state === 'failed').length,
      skipped: this.tasks.filter((t) => t.state === 'skipped').length,
      before,
      after,
      saved: Math.max(0, before - after)
    };
  }

  _jobsPath() {
    return this.userDataDir ? path.join(this.userDataDir, 'vzip-jobs.json') : '';
  }

  _loadJobs() {
    const file = this._jobsPath();
    if (!file) return {};
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return data && typeof data === 'object' ? data : {};
    } catch { return {}; }
  }

  _persist() {
    const file = this._jobsPath();
    if (!file) return;
    const snapshot = {};
    for (const task of this.tasks) {
      snapshot[task.key] = {
        state: task.state,
        out: task.outPath || '',
        size: task.resultSize || 0,
        srcSize: task.size
      };
    }
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
      fs.renameSync(tmp, file);
      this.jobs = snapshot;
    } catch { /* 写不了就不影响压缩 */ }
  }
}

module.exports = {
  VIDEO_EXTS, PROFILES, PROFILE_ORDER, STATE_LABELS,
  scanFolder, parseMediaInfo, probeMedia, lowBitrateReason, isIntermediate,
  resolveTool, outputRootFor, outputPathFor, chooseContainer, buildArgs,
  runEncode, verifyOutput, detectGpuEncoder, killTree, VzipScheduler
};
