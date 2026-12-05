'use strict';

const $ = (id) => document.getElementById(id);

const state = {
  config: null,
  page: 'home',
  parsed: null,
  videos: [],
  dl: null,
  batch: { total: 0, done: 0, ok: 0, skip: 0, fail: 0, errorFile: null, running: false },
  status: null,
  logTab: 'watchdog',
  favFiles: [],
  clipDismissed: false,
  tasks: { items: [], stats: { total: 0, ok: 0, skip: 0, fail: 0, retrying: 0 } },
  taskFilter: 'all',
  reparsing: false,
  customWall: null,
  media: { groups: [], busy: false },
  lastSaved: null,
  lan: { running: false, port: 0, urls: [] },
  filedl: { items: new Map(), running: false },
  // 视频压缩（v1.15）
  vzip: { tasks: [], running: false, paused: false, logs: [], summary: null, tools: null, outputRoot: '' },
  // 解析结果里的多档画质（v1.14），空数组表示该平台/视频只有一条直链
  qualities: [],
  qualityKey: '',
  // 并行任务小窗（v1.14）：key = `parse:<taskId>` / `filedl:<id>`
  dock: { rows: new Map(), folded: false, timer: null }
};

const WALLPAPERS = [
  { id: 'system', name: '系统渐变' },
  { id: 'apple-sequoia', name: 'Apple · Sequoia', file: '../assets/wallpapers/apple-sequoia.jpg' },
  { id: 'apple-sonoma', name: 'Apple · Sonoma', file: '../assets/wallpapers/apple-sonoma.jpg' },
  { id: 'apple-ventura', name: 'Apple · Ventura', file: '../assets/wallpapers/apple-ventura.jpg' },
  { id: 'apple-monterey', name: 'Apple · Monterey', file: '../assets/wallpapers/apple-monterey.jpg' },
  { id: 'apple-bigsur', name: 'Apple · Big Sur', file: '../assets/wallpapers/apple-bigsur.jpg' },
  { id: 'huawei-mist', name: '华为 · 雾江', file: '../assets/wallpapers/huawei-mist.jpg' },
  { id: 'huawei-lily', name: '华为 · 绿意', file: '../assets/wallpapers/huawei-lily.jpg' },
  { id: 'huawei-lake', name: '华为 · 湖畔', file: '../assets/wallpapers/huawei-lake.jpg' },
  { id: 'huawei-snow', name: '华为 · 雪岭', file: '../assets/wallpapers/huawei-snow.jpg' },
  { id: 'huawei-purple', name: '华为 · 紫韵', file: '../assets/wallpapers/huawei-purple.jpg' }
];

const ICON = (name) => `../assets/icons/${name}.svg`;
const taskIcon = (name) => `style="--ico:url('${ICON(name)}')"`;

const PLATFORM_RULES = [
  { label: '视频号', test: /weixin\.qq\.com\/sph|channels\.weixin/i },
  { label: '抖音', test: /douyin|iesdouyin/i },
  { label: '快手', test: /kuaishou/i },
  { label: '小红书', test: /xiaohongshu|xhslink/i },
  { label: '哔哩哔哩', test: /bilibili|b23\.tv/i },
  { label: '微博', test: /weibo/i },
  { label: '头条', test: /toutiao/i },
  { label: '皮皮虾', test: /pipix|ippzone/i },
  { label: '最右', test: /izuiyou/i }
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tidyError(err) {
  let msg = err && err.message ? err.message : String(err);
  msg = msg.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
  return msg;
}

function toast(message, type = 'info', timeout = 3200) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  $('toast-wrap').appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, timeout);
}

function fmtBytes(n) {
  if (!n && n !== 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function fmtTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

function extractUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s"'<>]+/i);
  return m ? m[0].replace(/['"，。；,.;]+$/, '') : null;
}

function platformOf(text) {
  const hit = PLATFORM_RULES.find((p) => p.test.test(String(text || '')));
  return hit ? hit.label : null;
}

/* ---------------- 阻尼弹簧按压 ---------------- */
function bindSpring(el, pressedScale = 0.955) {
  let raf = null;
  let x = 1;
  let v = 0;
  let pressed = false;
  let last = 0;

  const step = (t) => {
    if (!last) last = t;
    const dt = Math.min(0.033, (t - last) / 1000);
    last = t;
    const stiffness = 380;
    const damping = 24;
    const a = -stiffness * (x - 1) - damping * v;
    v += a * dt;
    x += v * dt;
    el.style.transform = `scale(${x.toFixed(4)})`;
    if (Math.abs(x - 1) < 0.0015 && Math.abs(v) < 0.02) {
      x = 1;
      v = 0;
      el.style.transform = '';
      raf = null;
      last = 0;
      return;
    }
    raf = requestAnimationFrame(step);
  };

  const release = () => {
    if (!pressed) return;
    pressed = false;
    if (raf) cancelAnimationFrame(raf);
    last = 0;
    raf = requestAnimationFrame(step);
  };

  el.addEventListener('pointerdown', () => {
    if (el.disabled) return;
    pressed = true;
    if (raf) cancelAnimationFrame(raf);
    raf = null;
    x = pressedScale;
    v = 0;
    el.style.transform = `scale(${x})`;
  });
  el.addEventListener('pointerup', release);
  el.addEventListener('pointerleave', release);
  el.addEventListener('pointercancel', release);
}

function bindSprings(root = document) {
  root.querySelectorAll('.btn, .mini, .paste-btn, .nav-item, .status-pill').forEach((el) => {
    if (el.dataset.spring) return;
    el.dataset.spring = '1';
    bindSpring(el, el.classList.contains('nav-item') ? 0.972 : 0.955);
  });
}

/* ---------------- 页面切换 ---------------- */
function go(page) {
  state.page = page;
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.page === page);
  });
  document.querySelectorAll('.page').forEach((p) => {
    p.classList.toggle('active', p.dataset.page === page);
  });
  $('content').scrollTop = 0;
  if (page === 'service') {
    refreshStatus();
    loadLogs(state.logTab);
  }
  if (page === 'tasks') loadTasks();
  if (page === 'lan') refreshLan();
  if (page === 'shutdown') refreshShutdown();
  if (page === 'comments') cmtOnEnter();
  const view = LAUNCHER_VIEWS.find((v) => v.page === page);
  if (view) refreshLauncher(view);
  window.dispatchEvent(new CustomEvent('xmax:page', { detail: { page } }));
}

/* ---------------- 配置 ---------------- */
async function patchConfig(patch) {
  try {
    state.config = await window.sv.setConfig(patch);
  } catch (err) {
    toast(tidyError(err), 'err');
  }
}

function applyConfig() {
  const c = state.config;
  $('out-dir-label').textContent = c.outDir;
  $('batch-dir').textContent = c.batchOutDir;
  $('fav-dir').textContent = c.favOutDir;
  $('fav-dir').title = c.favOutDir;
  $('fdl-dir').textContent = c.fileOutDir || c.outDir;
  $('batch-max').value = c.max;
  $('batch-delay').value = c.delay;
  $('batch-force').checked = !!c.force;
  $('fav-title').checked = c.withTitle !== false;
  $('fav-sessdata').value = c.sessdata || '';
  $('api-base').value = c.apiBase || '';
  $('close-tray').checked = c.closeToTray !== false;
  $('clip-watch').checked = c.clipboardWatch !== false;
  if (c.lastBatchFile) {
    $('batch-file').textContent = c.lastBatchFile;
    $('batch-file').title = c.lastBatchFile;
  }
}

/* ---------------- 剪切板 ---------------- */
async function readClipboardIntoInput(silent = false) {
  try {
    const text = await window.sv.readClipboard();
    const url = extractUrl(text);
    if (!url) {
      if (!silent) toast('剪切板里没有识别到链接', 'err');
      return false;
    }
    $('link-input').value = text.trim();
    hideClipTip();
    renderPlatformChips(url);
    if (!silent) toast('已读取剪切板链接', 'ok');
    return true;
  } catch (err) {
    if (!silent) toast(tidyError(err), 'err');
    return false;
  }
}

async function checkClipboardHint() {
  if (state.clipDismissed) return;
  const input = $('link-input');
  if (input.value.trim()) return;
  const text = await window.sv.readClipboard();
  const url = extractUrl(text);
  if (!url) return;
  const platform = platformOf(url) || '未知平台';
  $('clip-tip-text').textContent = `剪切板检测到${platform}链接，是否填入？`;
  $('clip-tip').hidden = false;
}

function hideClipTip() {
  $('clip-tip').hidden = true;
}

/* ---------------- 后台剪贴板确认条 ---------------- */
let clipBarData = null;
let clipBarTimer = null;

function showClipBar(payload) {
  if (!payload || !payload.url) return;
  clipBarData = payload;
  $('clip-bar-badge').textContent = payload.platform || '链接';
  $('clip-bar-title').textContent = `剪贴板里发现一条${payload.platform || ''}链接`;
  $('clip-bar-url').textContent = payload.url;

  const bar = $('clip-bar');
  bar.hidden = false;
  requestAnimationFrame(() => bar.classList.add('show'));

  // 20 秒没理会自动收起；链接仍可通过托盘菜单「从剪贴板解析」找回
  if (clipBarTimer) clearTimeout(clipBarTimer);
  clipBarTimer = setTimeout(() => hideClipBar(true), 20000);

  if (window.sv && window.sv.clipboardHandle) window.sv.clipboardHandle(payload);
}

function hideClipBar(handled) {
  const bar = $('clip-bar');
  if (!bar || bar.hidden) return;
  bar.classList.remove('show');
  if (clipBarTimer) {
    clearTimeout(clipBarTimer);
    clipBarTimer = null;
  }
  setTimeout(() => { bar.hidden = true; }, 260);
  if (handled && clipBarData && window.sv && window.sv.clipboardHandle) {
    window.sv.clipboardHandle(clipBarData);
  }
  clipBarData = null;
}

function clipBarFill() {
  const data = clipBarData;
  if (!data) return;
  go('parse');
  $('link-input').value = data.text || data.url;
  renderPlatformChips(data.url);
  hideClipBar(false);
}

function clipBarGo() {
  const data = clipBarData;
  if (!data) return;
  clipBarFill();
  doParse();
}

function initClipboardBridge() {
  if (!window.sv || !window.sv.onClipboardLink) return;
  window.sv.onClipboardLink((payload) => showClipBar(payload));
  window.sv.onClipboardNotice((payload) => {
    if (payload && payload.message) toast(payload.message, 'err');
  });

  const go2 = $('clip-bar-go');
  const fill = $('clip-bar-fill');
  const close = $('clip-bar-x');
  if (go2) go2.addEventListener('click', clipBarGo);
  if (fill) fill.addEventListener('click', clipBarFill);
  if (close) close.addEventListener('click', () => hideClipBar(true));

  // 渲染层刷新后，把上一次还没来得及处理的链接找回来
  window.sv.clipboardPending()
    .then((pending) => { if (pending) showClipBar(pending); })
    .catch(() => {});
}

function renderPlatformChips(text) {
  const wrapped = $('platform-chips');
  wrapped.innerHTML = '';
  const platform = platformOf(text);
  if (!platform) return;
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = platform;
  wrapped.appendChild(badge);
  const hint = document.createElement('span');
  hint.className = 'hint';
  hint.textContent = '已识别平台，可直接解析';
  wrapped.appendChild(hint);
}

/* ---------------- 解析 ---------------- */
function setParsing(busy) {
  const btn = $('parse-btn');
  btn.disabled = busy;
  btn.querySelector('.spinner').hidden = !busy;
  btn.querySelector('.btn-label').textContent = busy ? '解析中…' : '开始解析';
}

async function doParse() {
  const text = $('link-input').value.trim();
  if (!text) {
    toast('请先粘贴分享链接或文案', 'err');
    return;
  }
  setParsing(true);
  state.parseText = text;
  $('parse-empty').hidden = true;
  $('result-card').hidden = true;
  try {
    const data = await window.sv.parse(text);
    state.parsed = data;
    state.videos = (data.videos || []).filter((v) => v && v.url);
    renderResult(data);
    toast('解析成功', 'ok');
  } catch (err) {
    $('parse-empty').hidden = false;
    toast(tidyError(err), 'err', 4200);
  } finally {
    setParsing(false);
  }
}

function renderResult(data) {
  const card = $('result-card');
  card.hidden = false;

  $('result-platform').textContent = data.platform || '平台';
  const user = $('result-user');
  if (data.user) {
    user.textContent = data.user;
    user.hidden = false;
  } else {
    user.hidden = true;
  }

  const count = $('result-count');
  if (data.videos && data.videos.length > 1) {
    count.textContent = `共 ${data.videos.length} 个分P`;
    count.hidden = false;
  } else {
    count.hidden = true;
  }

  $('result-title').textContent = data.title || '未命名视频';
  const desc = $('result-desc');
  desc.textContent = data.description || '';
  desc.hidden = !data.description;

  const linkText = data.url || (state.videos[0] && state.videos[0].url) || '（无直链，可能是图集内容）';
  $('result-link').textContent = linkText;
  $('result-link').title = linkText;

  const img = $('cover-img');
  img.classList.remove('ready');
  img.onload = () => img.classList.add('ready');
  img.onerror = () => img.classList.remove('ready');
  if (data.cover) img.src = data.cover;

  const select = $('video-select');
  select.innerHTML = '';
  if (state.videos.length > 1) {
    state.videos.forEach((v, i) => {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = `P${v.index || i + 1} · ${v.title || '分P'}`;
      select.appendChild(opt);
    });
    select.value = '0';
    $('video-select-wrap').hidden = false;
  } else {
    $('video-select-wrap').hidden = true;
  }

  $('dl-progress').hidden = true;
  // 画质选项：解析服务给了多档码流才出现（抖音常见 原画 / 1080p / 720p / 540p）
  renderQualityPick(data);
  $('download-btn').disabled = false;
  $('download-btn').hidden = !(data.url || state.videos.length);
  $('cmt-btn').hidden = !/抖音|douyin|bilibili|b站/i.test(data.platform || '');
  $('out-dir-label').textContent = state.config.outDir;

  renderMedia(data);
}

function qualityText(q) {
  if (!q) return '原画';
  if (!q.size) return q.label;
  return `${q.label} · ${q.estimated ? '约 ' : ''}${fmtBytes(q.size)}`;
}

/* 画质下拉（v1.14）：抖音原画是最高码流，3 分钟竖屏视频常见 50 MB 以上，
   同一视频的 720p/540p 档位往往只有它的三分之一到一半，选档即省体积 */
function renderQualityPick(data) {
  const list = Array.isArray(data && data.qualities) ? data.qualities : [];
  state.qualities = list;
  const wrap = $('quality-pick-wrap');
  const select = $('quality-pick');
  select.innerHTML = '';
  if (list.length < 2) {
    wrap.hidden = true;
    state.qualityKey = '';
    return;
  }

  // 记住上次选的档位：不想每次都被原画撑爆硬盘
  const prefer = (state.config && state.config.download && state.config.download.quality) || '';
  const hit = list.find((q) => q.key === prefer);
  state.qualityKey = (hit && hit.key) || list[0].key;

  list.forEach((q) => {
    const opt = document.createElement('option');
    opt.value = q.key;
    opt.textContent = qualityText(q);
    select.appendChild(opt);
  });
  select.value = state.qualityKey;
  wrap.hidden = false;
}

function currentQuality() {
  const list = state.qualities || [];
  if (!list.length) return null;
  return list.find((q) => q.key === state.qualityKey) || list[0];
}

function currentVideo() {
  if (state.videos.length > 1) {
    const i = Number($('video-select').value) || 0;
    const v = state.videos[i];
    if (v) return { url: v.url, title: v.title || state.parsed.title, index: i + 1, quality: null };
  }
  if (state.parsed) {
    const q = currentQuality();
    return {
      url: (q && q.url) || state.parsed.url || (state.videos[0] && state.videos[0].url),
      title: state.parsed.title,
      index: state.videos.length === 1 ? 1 : 0,
      quality: q
    };
  }
  return null;
}

function dlConnections() {
  const sel = $('dl-conn');
  if (!sel) return -1;
  const v = sel.value;
  return v === '' ? -1 : Number(v);
}

function fmtEta(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const s = Math.round(seconds);
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
  return `${Math.floor(s / 3600)} 时 ${Math.floor((s % 3600) / 60)} 分`;
}

// 进度事件密度高（多分片并发），统一用 rAF 合并成一帧一次 DOM 写，
// 避免每次进度都触发样式计算与重排，这是旧版拖动窗口/滚动时卡顿的另一半原因。
let dlFrame = null;
let dlPending = null;

function queueProgressPaint(p) {
  dlPending = p;
  if (dlFrame) return;
  dlFrame = requestAnimationFrame(() => {
    dlFrame = null;
    const data = dlPending;
    dlPending = null;
    if (!data) return;
    // 任务已经收尾（进度条收起）就不再被迟到的进度事件改写成"还在下"
    if ($('dl-progress').classList.contains('is-done')) return;
    const track = $('dl-track');
    const bar = $('dl-bar');
    const stat = $('dl-stat');
    if (data.percent === null || data.percent === undefined) {
      track.classList.add('indeterminate');
    } else {
      track.classList.remove('indeterminate');
      bar.style.transform = `scaleX(${Math.min(1, data.percent / 100)})`;
    }
    const totalPart = data.total ? ` / ${fmtBytes(data.total)}` : '';
    const eta = data.total && data.speed
      ? fmtEta((data.total - data.received) / data.speed)
      : '';
    const parts = [`${fmtBytes(data.received)}${totalPart}`, `${fmtBytes(data.speed)}/s`];
    if (eta) parts.push(`剩 ${eta}`);
    if (data.connections) parts.push(`${data.connections} 线程`);
    stat.textContent = parts.join(' · ');
  });
}

function resetProgressBar() {
  if (dlFrame) { cancelAnimationFrame(dlFrame); dlFrame = null; }
  dlPending = null;
  const bar = $('dl-bar');
  const track = $('dl-track');
  if (bar) bar.style.transform = 'scaleX(0)';
  if (track) track.classList.remove('indeterminate');
}

async function doDownload() {
  const video = currentVideo();
  if (!video || !video.url) {
    toast('这条内容没有视频直链，可直接下载下方图集 / 实况', 'err');
    return;
  }

  const taskId = `dl-${Date.now()}`;
  const hadRunning = !!state.dl;
  state.dl = { taskId, path: null };

  const progress = $('dl-progress');
  progress.hidden = false;
  progress.classList.remove('is-done');
  $('dl-track').classList.remove('indeterminate');
  resetProgressBar();
  $('dl-name').textContent = video.title || 'video.mp4';
  $('dl-stat').textContent = '连接中…';
  $('dl-hint').textContent = `保存到 ${state.config.outDir}`;
  $('dl-cancel').hidden = false;
  $('dl-reveal').hidden = true;
  $('download-btn').disabled = true;
  if (hadRunning) toast('上一个任务已转入后台继续下载，完成 / 失败都会弹提示', 'info');

  // 非原画档位在文件名上标一下，免得和原画混在一起分不清
  const qTag = video.quality && video.quality.key !== 'original' ? `_${video.quality.label}` : '';
  const filename = video.index
    ? `${video.title || 'video'}_P${video.index}${qTag}`
    : (video.title || 'video') + qTag;

  try {
    const res = await window.sv.download({
      url: video.url,
      outDir: state.config.outDir,
      filename,
      connections: dlConnections(),
      taskId,
      // 掉线时主进程用这条分享链接重新解析拿新直链（直链本身有签名时效）
      sourceUrl: (state.parsed && state.parsed.sourceUrl) || $('link-input').value.trim(),
      quality: state.qualityKey
    });
    state.lastSaved = res.path;
    if (state.dl && state.dl.taskId === taskId) {
      state.dl.path = res.path;
      $('dl-bar').style.transform = 'scaleX(1)';
      $('dl-hint').textContent = `已保存 · ${res.path}`;
      $('dl-reveal').hidden = false;
      $('dl-stat').textContent = `${fmtBytes(res.bytes)}${res.connections ? ` · ${res.connections} 线程` : ''}${res.resumed ? ' · 已续传' : ''}`;
      // 任务结束就收起进度条：满格进度条一直挂着会让人以为还没下完
      progress.classList.add('is-done');
    }
    const connInfo = res.connections ? ` · ${res.connections} 线程` : '';
    const reconnect = res.refreshed ? ` · 重连 ${res.refreshed} 次` : '';
    toast(`下载完成 · ${fmtBytes(res.bytes)}${connInfo}${reconnect}`, 'ok');
    if (res.diskMbps && res.diskMbps < 3.5) {
      toast(`保存盘写入只有 ${res.diskMbps} MB/s，换到本机固态盘会明显更快`, 'info', 6000);
    }
  } catch (err) {
    const msg = tidyError(err);
    if (/已取消/.test(msg)) {
      if (state.dl && state.dl.taskId === taskId) {
        $('dl-hint').textContent = '下载已取消 · 再次点击「下载视频」可断点续传';
        $('dl-stat').textContent = '';
        progress.classList.add('is-done');
      }
      toast('已取消下载', 'info');
    } else {
      if (state.dl && state.dl.taskId === taskId) {
        $('dl-hint').textContent = msg;
        $('dl-stat').textContent = '';
        progress.classList.add('is-done');
      }
      toast(msg, 'err', 4600);
    }
  } finally {
    $('download-btn').disabled = false;
    if (state.dl && state.dl.taskId === taskId) {
      $('dl-cancel').hidden = true;
      state.dl = null;
    }
  }
}

/* ---------------- 并行任务小窗（v1.14） ---------------- */
// 解析下载开始新任务时，上一条会自动转入后台继续下；加速下载本身也会并行多条。
// 界面只跟最新一条，其余的肉眼看不见——这里把它们汇总到右下角一个小窗：
// 跨页面可见、可折叠，任务结束收起进度条并在 8 秒后自动消失。
const DOCK_LINGER_MS = 8000;

const DOCK_STATUS = {
  active: { label: '下载中', cls: 'live' },
  queued: { label: '排队中', cls: 'soft' },
  done: { label: '已完成', cls: 'ok' },
  fail: { label: '失败', cls: 'err' },
  cancel: { label: '已取消', cls: 'soft' }
};

let dockFrame = null;

function dockSchedule() {
  if (dockFrame) return;
  dockFrame = requestAnimationFrame(() => {
    dockFrame = null;
    dockPaint();
  });
}

function dockSet(key, patch) {
  const prev = state.dock.rows.get(key);
  if (!prev && !patch) return;
  state.dock.rows.set(key, Object.assign({
    key, status: 'active', percent: null, received: 0, total: 0, speed: 0,
    path: '', error: '', note: '', doneAt: 0
  }, prev, patch));
  dockSchedule();
}

function dockStart(key, patch) {
  dockSet(key, Object.assign({ doneAt: 0 }, patch));
}

function dockEnd(key, patch) {
  if (!state.dock.rows.has(key)) return; // 没登记过的任务（如图集图片）不进小窗
  dockSet(key, Object.assign({ status: 'done', speed: 0, doneAt: Date.now() }, patch));
}

function dockCancel(row) {
  if (row.source === 'filedl' && typeof window.sv.filedlCancel === 'function') window.sv.filedlCancel(row.id);
  else window.sv.cancelDownload(row.id);
}

function dockToggleFold() {
  state.dock.folded = !state.dock.folded;
  dockPaint();
}

function dockEnsureRow(row) {
  const body = $('p-dock-body');
  let el = body.querySelector(`[data-dock="${row.key}"]`);
  if (el) return el;
  el = document.createElement('div');
  el.className = 'p-row';
  el.dataset.dock = row.key;
  el.innerHTML = [
    '<div class="p-row-top">',
    '  <span class="p-row-name ellipsis"></span>',
    '  <span class="badge p-row-badge">下载中</span>',
    '</div>',
    '<div class="progress p-row-track"><i></i></div>',
    '<div class="p-row-bot">',
    '  <span class="hint mono p-row-info">—</span>',
    '  <span class="p-row-acts">',
    '    <button class="mini p-row-cancel">取消</button>',
    '    <button class="mini p-row-reveal" hidden>打开</button>',
    '  </span>',
    '</div>'
  ].join('');
  body.appendChild(el);
  return el;
}

function dockPaintRow(row) {
  const el = dockEnsureRow(row);
  const st = DOCK_STATUS[row.status] || DOCK_STATUS.active;
  const nameEl = el.querySelector('.p-row-name');
  nameEl.textContent = row.name || row.url || '任务';
  nameEl.title = row.url || row.name || '';
  const badge = el.querySelector('.p-row-badge');
  badge.textContent = st.label;
  badge.className = `badge p-row-badge ${st.cls}`;

  // 进度条只在传输中出现；结束就收起，别留一条满格条让人以为没下完
  const track = el.querySelector('.p-row-track');
  const live = row.status === 'active' || row.status === 'queued';
  track.hidden = !live;
  if (live) {
    const indeterminate = row.status === 'queued' || !row.total;
    track.classList.toggle('indeterminate', indeterminate);
    if (!indeterminate) {
      track.querySelector('i').style.transform = `scaleX(${Math.min(1, (row.percent || 0) / 100)})`;
    }
  }

  const info = el.querySelector('.p-row-info');
  if (row.status === 'active' && row.note) {
    // 重连 / 重新解析这类临时状态优先显示，等下一次进度事件覆盖回速度
    info.textContent = row.note;
    info.classList.add('is-note');
  } else if (row.status === 'active') {
    info.classList.remove('is-note');
    const totalPart = row.total ? ` / ${fmtBytes(row.total)}` : '';
    const eta = row.total && row.speed ? fmtEta((row.total - row.received) / row.speed) : '';
    const bits = [`${fmtBytes(row.received)}${totalPart}`, `${fmtBytes(row.speed)}/s`];
    if (eta) bits.push(`剩 ${eta}`);
    info.textContent = bits.join(' · ');
  } else if (row.status === 'done') {
    info.textContent = row.total ? fmtBytes(row.total) : '已保存';
  } else if (row.status === 'queued') {
    info.textContent = '排队中…';
  } else {
    info.textContent = row.error || '';
  }

  el.querySelector('.p-row-cancel').hidden = !(row.status === 'active' || row.status === 'queued');
  el.querySelector('.p-row-reveal').hidden = !row.path;
}

function dockPaint() {
  const dockEl = $('p-dock');
  const body = $('p-dock-body');
  if (!dockEl || !body) return;

  const rows = [...state.dock.rows.values()];
  if (!rows.length) {
    dockEl.hidden = true;
    body.innerHTML = '';
    return;
  }

  dockEl.hidden = false;
  const running = rows.filter((r) => !r.doneAt);
  const speed = running.reduce((sum, r) => sum + (r.speed || 0), 0);
  $('p-dock-title').textContent = running.length ? `并行任务 · ${running.length} 个下载中` : '并行任务 · 已全部结束';
  $('p-dock-sum').textContent = running.length && speed ? `${fmtBytes(speed)}/s` : '';
  dockEl.classList.toggle('is-fold', !!state.dock.folded);
  $('p-dock-fold').textContent = state.dock.folded ? '+' : '–';

  rows.forEach(dockPaintRow);
  // 到期的结束行整条移除
  body.querySelectorAll('[data-dock]').forEach((el) => {
    if (!state.dock.rows.has(el.dataset.dock)) el.remove();
  });
  dockArmPrune();
}

function dockArmPrune() {
  if (state.dock.timer) return;
  if (![...state.dock.rows.values()].some((r) => r.doneAt)) return;
  state.dock.timer = setTimeout(() => {
    state.dock.timer = null;
    const now = Date.now();
    let dropped = false;
    for (const [key, row] of state.dock.rows) {
      if (row.doneAt && now - row.doneAt >= DOCK_LINGER_MS) {
        state.dock.rows.delete(key);
        dropped = true;
      }
    }
    if (dropped) dockPaint();
    dockArmPrune();
  }, 800);
}

/* ---------------- 视频压缩（v1.15） ---------------- */
function vzipCfg() {
  return (state.config && state.config.videoZip) || {};
}

function vzipDuration(seconds) {
  if (!(seconds > 0)) return '-';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

function vzipBitrate(info) {
  const bps = info && (info.videoBitrate || info.formatBitrate);
  return bps ? `${(bps / 1000000).toFixed(1)} Mb/s` : '-';
}

function vzipApplyConfig() {
  const cfg = vzipCfg();
  $('vzip-threshold').value = String(cfg.thresholdMb != null ? cfg.thresholdMb : 500);
  $('vzip-profile').value = cfg.profile || 'balanced';
  $('vzip-container').value = cfg.container || 'mkv';
  $('vzip-recursive').checked = cfg.recursive !== false;
  $('vzip-gpu').checked = !!cfg.useGpu;
  $('vzip-output-mode').value = cfg.outputMode || 'auto';
  $('vzip-output-label').textContent = cfg.outputDir || '';
  $('vzip-original').value = cfg.originalAction || 'keep';
  $('vzip-ffmpeg-dir').value = cfg.ffmpegDir || '';
  $('vzip-cpu').value = String(cfg.maxConcurrencyCpu || 1);
  $('vzip-gpu-threads').value = String(cfg.maxConcurrencyGpu || 2);
  $('vzip-pcm').checked = cfg.transcodePcmAudio !== false;
  $('vzip-vmaf').checked = !!cfg.verifyVmaf;
  $('vzip-lowbitrate').checked = cfg.skipLowBitrate !== false;
  $('vzip-folder').textContent = cfg.lastFolder || '尚未选择文件夹';
}

async function vzipPatch(patch) {
  await patchConfig({ videoZip: patch });
  vzipApplyConfig();
}

async function vzipRefreshEngine() {
  if (typeof window.sv.vzipStatus !== 'function') return;
  try {
    const tools = await window.sv.vzipStatus();
    state.vzip.tools = tools;
    $('vzip-engine').textContent = tools.ffmpeg && tools.ffprobe ? 'ffmpeg 已就绪' : '缺少 ffmpeg / ffprobe';
    $('vzip-engine').classList.toggle('ok', !!(tools.ffmpeg && tools.ffprobe));
    $('vzip-engine').title = `ffmpeg: ${tools.ffmpeg || '未找到'}\nffprobe: ${tools.ffprobe || '未找到'}`;
  } catch (err) {
    $('vzip-engine').textContent = 'ffmpeg 检测失败';
    $('vzip-engine').title = tidyError(err);
  }
}

async function vzipRefreshOutput() {
  const root = vzipCfg().lastFolder || '';
  if (!root || typeof window.sv.vzipOutputDir !== 'function') return;
  try {
    state.vzip.outputRoot = await window.sv.vzipOutputDir(root);
  } catch { state.vzip.outputRoot = ''; }
}

function vzipRenderRow(row, task) {
  const info = task.info || {};
  row.querySelector('.vzip-name').textContent = task.name || task.src;
  row.querySelector('.vzip-name').title = [task.src, task.message, task.outPath].filter(Boolean).join('\n');
  row.children[2].textContent = fmtBytes(task.size);
  row.children[3].textContent = vzipDuration(info.durationS);
  row.children[4].textContent = info.width && info.height ? `${info.width}×${info.height}` : '-';
  row.children[5].textContent = `${info.videoCodec || '-'}${info.hdr ? ' · HDR' : ''}`;
  row.children[6].textContent = vzipBitrate(info);
  const stateEl = row.querySelector('.vzip-state');
  stateEl.textContent = task.stateLabel || task.state;
  stateEl.className = `vzip-state ${task.state}`;
  stateEl.title = task.message || '';
  const track = row.querySelector('.vzip-track');
  const isEncoding = task.state === 'encoding' || task.state === 'verifying';
  track.hidden = !isEncoding;  // 结束就收起进度条，不留满格条误导
  if (isEncoding) track.querySelector('i').style.transform = `scaleX(${Math.min(1, (task.progress || 0) / 100)})`;

  const check = row.querySelector('input[type="checkbox"]');
  check.checked = !!task.selected;
  check.disabled = state.vzip.running;
}

function vzipRender() {
  const tasks = state.vzip.tasks;
  const rows = $('vzip-rows');
  rows.innerHTML = '';
  tasks.forEach((task) => {
    const row = document.createElement('div');
    row.className = 'vzip-tr';
    row.dataset.key = task.key;
    row.innerHTML = [
      '<span><input type="checkbox" class="vzip-pick-one" checked></span>',
      '<span class="vzip-name"></span>',
      '<span></span><span></span><span></span><span></span><span></span>',
      '<span class="vzip-state"></span>',
      '<span><div class="progress vzip-track" hidden><i></i></div></span>'
    ].join('');
    row.querySelector('.vzip-pick-one').addEventListener('change', (e) => {
      task.selected = e.target.checked;
      vzipSummary();
    });
    rows.appendChild(row);
    vzipRenderRow(row, task);
  });

  $('vzip-table').hidden = !tasks.length;
  $('vzip-empty').hidden = !!tasks.length;
  $('vzip-count').textContent = tasks.length
    ? `${tasks.length} 个文件 · 共 ${fmtBytes(tasks.reduce((n, t) => n + t.size, 0))}`
    : '尚未扫描';
  const all = $('vzip-all');
  all.checked = !!tasks.length && tasks.every((t) => t.selected);
  all.disabled = state.vzip.running;
  $('vzip-pause').textContent = state.vzip.paused ? '继续' : '暂停';
  $('vzip-pause').disabled = !state.vzip.running;
  $('vzip-stop').disabled = !state.vzip.running;
  $('vzip-start').disabled = state.vzip.running || !tasks.some((t) => t.selected && t.state === 'pending');
  vzipSummary();
}

function vzipSummary() {
  const selected = state.vzip.tasks.filter((t) => t.selected);
  const bytes = selected.reduce((n, t) => n + t.size, 0);
  $('vzip-summary').textContent = selected.length
    ? `已选 ${selected.length} 个 · ${fmtBytes(bytes)}`
    : '尚未选择任务';
}

let vzipFrame = null;
function vzipSchedulePaint() {
  if (vzipFrame) return;
  vzipFrame = requestAnimationFrame(() => {
    vzipFrame = null;
    state.vzip.tasks.forEach((task) => {
      const row = $('vzip-rows').querySelector(`[data-key="${CSS.escape(task.key)}"]`);
      if (row) vzipRenderRow(row, task);
    });
    const done = state.vzip.tasks.filter((t) => t.state === 'done').length;
    $('vzip-overall-bar').style.transform = `scaleX(${
      state.vzip.tasks.length ? done / state.vzip.tasks.length : 0
    })`;
  });
}

function vzipHandleTask(task) {
  if (!task || !task.key) return;
  const idx = state.vzip.tasks.findIndex((t) => t.key === task.key);
  if (idx >= 0) state.vzip.tasks[idx] = Object.assign({}, state.vzip.tasks[idx], task);
  else state.vzip.tasks.push(task);
  vzipSchedulePaint();
}

function vzipHandleLog(line) {
  state.vzip.logs.push(String(line || ''));
  if (state.vzip.logs.length > 500) state.vzip.logs.shift();
  const box = $('vzip-logbox');
  if (!box.hidden) {
    box.textContent = state.vzip.logs.join('\n');
    box.scrollTop = box.scrollHeight;
  }
}

function vzipHandleDone(summary) {
  state.vzip.running = false;
  state.vzip.paused = false;
  state.vzip.summary = summary;
  const saved = fmtBytes(summary.saved || 0);
  $('vzip-summary').textContent =
    `完成 ${summary.done} · 跳过 ${summary.skipped} · 失败 ${summary.failed} · 省下 ${saved}`;
  $('vzip-pause').disabled = true;
  $('vzip-stop').disabled = true;
  $('vzip-start').disabled = !state.vzip.tasks.some((t) => t.selected && t.state === 'pending');
  vzipSchedulePaint();
  toast(`压缩结束 · 省下 ${saved}`, 'ok', 4200);
}

async function vzipScan() {
  const root = $('vzip-folder').textContent.trim();
  if (!root || root === '尚未选择文件夹') {
    toast('请先选择要扫描的文件夹', 'err');
    return;
  }
  const btn = $('vzip-scan');
  btn.disabled = true;
  btn.textContent = '扫描中…';
  try {
    const res = await window.sv.vzipScan({
      root,
      thresholdMb: Number($('vzip-threshold').value) || 500,
      recursive: $('vzip-recursive').checked
    });
    state.vzip.tasks = res.tasks || [];
    state.vzip.summary = null;
    $('vzip-overall-bar').style.transform = 'scaleX(0)';
    await vzipRefreshOutput();
    vzipRender();
    toast(`扫描完成 · ${state.vzip.tasks.length} 个文件`, 'ok');
  } catch (err) {
    toast(tidyError(err), 'err', 4600);
  } finally {
    btn.disabled = false;
    btn.textContent = '扫描';
  }
}

async function vzipStart() {
  if (!state.vzip.tasks.some((t) => t.selected && t.state === 'pending')) {
    toast('没有待压缩的任务', 'err');
    return;
  }
  try {
    await vzipPatch({
      thresholdMb: Number($('vzip-threshold').value) || 500,
      profile: $('vzip-profile').value,
      container: $('vzip-container').value,
      recursive: $('vzip-recursive').checked,
      useGpu: $('vzip-gpu').checked,
      outputMode: $('vzip-output-mode').value,
      originalAction: $('vzip-original').value,
      ffmpegDir: $('vzip-ffmpeg-dir').value.trim(),
      maxConcurrencyCpu: Number($('vzip-cpu').value) || 1,
      maxConcurrencyGpu: Number($('vzip-gpu-threads').value) || 2,
      transcodePcmAudio: $('vzip-pcm').checked,
      verifyVmaf: $('vzip-vmaf').checked,
      skipLowBitrate: $('vzip-lowbitrate').checked
    });
    state.vzip.running = true;
    state.vzip.paused = false;
    state.vzip.logs = [];
    await vzipRefreshEngine();
    await vzipRefreshOutput();
    await window.sv.vzipStart({ tasks: state.vzip.tasks, root: vzipCfg().lastFolder });
    vzipRender();
  } catch (err) {
    state.vzip.running = false;
    toast(tidyError(err), 'err', 5200);
    vzipRender();
  }
}

async function vzipPauseToggle() {
  try {
    if (state.vzip.paused) await window.sv.vzipResume();
    else await window.sv.vzipPause();
    state.vzip.paused = !state.vzip.paused;
    vzipRender();
  } catch (err) {
    toast(tidyError(err), 'err');
  }
}

async function vzipStop() {
  try {
    await window.sv.vzipStop();
    toast('正在停止压缩任务…', 'info');
  } catch (err) {
    toast(tidyError(err), 'err');
  }
}

function bindVzip() {
  if (typeof window.sv.vzipStatus !== 'function') return;
  $('vzip-pick').addEventListener('click', async () => {
    const dir = await window.sv.pickDir({ defaultPath: vzipCfg().lastFolder || 'D:\\Downloads' });
    if (!dir) return;
    await vzipPatch({ lastFolder: dir });
    await vzipRefreshOutput();
  });
  $('vzip-clip').addEventListener('click', async () => {
    try {
      const text = await window.sv.readClipboard();
      if (!text || !text.trim()) { toast('剪切板是空的', 'err'); return; }
      await vzipPatch({ lastFolder: text.trim() });
      await vzipRefreshOutput();
      toast('已读取文件夹路径', 'ok');
    } catch (err) { toast(tidyError(err), 'err'); }
  });
  $('vzip-scan').addEventListener('click', vzipScan);
  $('vzip-start').addEventListener('click', vzipStart);
  $('vzip-pause').addEventListener('click', vzipPauseToggle);
  $('vzip-stop').addEventListener('click', vzipStop);
  $('vzip-all').addEventListener('change', (e) => {
    state.vzip.tasks.forEach((t) => { t.selected = e.target.checked; });
    vzipRender();
  });
  $('vzip-output-mode').addEventListener('change', async (e) => {
    await vzipPatch({ outputMode: e.target.value });
    await vzipRefreshOutput();
  });
  $('vzip-output-pick').addEventListener('click', async () => {
    const dir = await window.sv.pickDir({ defaultPath: vzipCfg().outputDir || 'D:\\Downloads' });
    if (!dir) return;
    await vzipPatch({ outputMode: 'custom', outputDir: dir });
    await vzipRefreshOutput();
  });
  $('vzip-ffmpeg-dir').addEventListener('change', async (e) => {
    await vzipPatch({ ffmpegDir: e.target.value.trim() });
    await vzipRefreshEngine();
  });
  $('vzip-gpu').addEventListener('change', async () => {
    if (!$('vzip-gpu').checked || typeof window.sv.vzipGpu !== 'function') return;
    try {
      const r = await window.sv.vzipGpu();
      if (!r.encoder) {
        $('vzip-gpu').checked = false;
        toast('未检测到硬件编码器，已回退 CPU 档', 'info', 4200);
      } else {
        toast(`检测到 ${r.label}`, 'ok');
      }
    } catch (err) { toast(tidyError(err), 'err'); }
  });
  $('vzip-open-output').addEventListener('click', async () => {
    if (!state.vzip.outputRoot) await vzipRefreshOutput();
    const root = state.vzip.outputRoot;
    if (!root) { toast('还没有输出目录，先扫描一次', 'info'); return; }
    window.sv.reveal(root);
  });
  $('vzip-log').addEventListener('click', () => {
    const box = $('vzip-logbox');
    box.hidden = !box.hidden;
    $('vzip-log').textContent = box.hidden ? '日志' : '隐藏日志';
    if (!box.hidden) {
      box.textContent = state.vzip.logs.join('\n');
      box.scrollTop = box.scrollHeight;
    }
  });

  window.sv.onVzipTask(vzipHandleTask);
  window.sv.onVzipLog(vzipHandleLog);
  window.sv.onVzipDone(vzipHandleDone);
  vzipApplyConfig();
  vzipRefreshEngine();
}

// 加速下载的任务统一走这里进小窗
function dockSyncFdl(item) {
  const key = `filedl:${item.id}`;
  if (item.status === 'probe' || item.status === 'queued' || item.status === 'active') {
    dockStart(key, {
      source: 'filedl',
      id: item.id,
      name: item.name || '',
      url: item.url,
      status: item.status === 'active' ? 'active' : 'queued',
      percent: item.percent == null ? null : item.percent,
      received: item.received || 0,
      total: item.total || 0,
      speed: item.speed || 0,
      path: item.path || '',
      error: ''
    });
    return;
  }
  const status = item.status === 'done' || item.status === 'skip'
    ? 'done'
    : (item.status === 'cancel' ? 'cancel' : 'fail');
  dockEnd(key, {
    status,
    percent: item.percent,
    received: item.received || 0,
    total: item.total || 0,
    path: item.path || '',
    error: status === 'done' ? '' : (item.error || '')
  });
}

function bindDock() {
  const body = $('p-dock-body');
  if (!body) return;
  body.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    const host = btn && btn.closest('[data-dock]');
    if (!host) return;
    const row = state.dock.rows.get(host.dataset.dock);
    if (!row) return;
    if (btn.classList.contains('p-row-cancel')) dockCancel(row);
    if (btn.classList.contains('p-row-reveal') && row.path) window.sv.reveal(row.path);
  });
  $('p-dock-head').addEventListener('click', (e) => {
    if (e.target.closest('.p-dock-fold')) return;
    dockToggleFold();
  });
  $('p-dock-fold').addEventListener('click', dockToggleFold);
}

// 渲染层刷新后把仍在下载的任务捞回来（主进程持有真实列表）
async function restoreDock() {
  if (typeof window.sv.runningDownloads !== 'function') return;
  try {
    const list = await window.sv.runningDownloads();
    (list || []).forEach((t) => {
      dockStart(`parse:${t.taskId}`, {
        source: 'parse',
        id: t.taskId,
        name: t.name || '视频',
        status: 'active'
      });
    });
  } catch { /* 拿不到就等新任务 */ }
}

/* ---------------- 图集 / 实况 ---------------- */
function mediaGroups(data) {
  const lives = (data.livePhotos || []).filter((p) => p && p.image);
  if (lives.length) {
    return lives.map((p) => ({ type: 'live', image: p.image, video: p.video || '' }));
  }
  return (data.images || []).filter(Boolean).map((u) => ({ type: 'image', image: u, video: '' }));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function renderMedia(data) {
  const groups = mediaGroups(data);
  state.media.groups = groups;
  const block = $('media-block');
  const grid = $('media-grid');
  grid.innerHTML = '';

  if (!groups.length) {
    block.hidden = true;
    return;
  }

  const isLive = groups[0].type === 'live';
  block.hidden = false;
  $('media-kind').textContent = isLive ? '实况' : '图集';
  $('media-count').textContent = isLive
    ? `${groups.length} 组 · 每组含图片与视频`
    : `${groups.length} 张图片`;

  groups.forEach((g, i) => {
    const tile = document.createElement('div');
    tile.className = 'media-tile';
    tile.style.backgroundImage = `url("${g.image}")`;

    if (isLive) {
      const tag = document.createElement('span');
      tag.className = 'm-live';
      tag.textContent = '实况';
      tile.appendChild(tag);
    }

    const btn = document.createElement('button');
    btn.className = 'm-dl';
    btn.title = isLive ? '下载这组实况（图片 + 视频）' : '下载这张图片';
    const ico = document.createElement('span');
    ico.className = 'ico';
    ico.style.setProperty('--ico', `url("${ICON('download')}")`);
    btn.appendChild(ico);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      downloadMediaGroups([g], { index: i + 1, total: groups.length });
    });
    tile.appendChild(btn);
    grid.appendChild(tile);
  });
}

async function downloadOneMedia(url, filename, kind) {
  const taskId = `media-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  state.dl = { taskId, path: null, owner: 'media' };
  $('dl-track').classList.remove('indeterminate');
  resetProgressBar();
  const res = await window.sv.downloadMedia({
    url,
    outDir: state.config.outDir,
    filename,
    kind,
    connections: dlConnections(),
    taskId
  });
  if (state.dl && state.dl.taskId === taskId) state.dl.path = res.path;
  state.lastSaved = res.path;
  return res;
}

async function downloadMediaGroups(groups, opts = {}) {
  if (!groups.length || state.media.busy) return;
  const title = (state.parsed && state.parsed.title) || 'media';
  state.media.busy = true;

  const progress = $('dl-progress');
  progress.hidden = false;
  progress.classList.remove('is-done');
  $('dl-track').classList.remove('indeterminate');
  resetProgressBar();
  $('dl-name').textContent = '准备下载…';
  $('dl-stat').textContent = '';
  $('dl-hint').textContent = `保存到 ${state.config.outDir}`;
  $('dl-cancel').hidden = false;
  $('dl-reveal').hidden = true;
  $('media-all').disabled = true;

  let ok = 0;
  let fail = 0;
  let cancelled = false;

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const seq = pad2((opts.index ? opts.index - 1 : 0) + i + 1);
    const base = g.type === 'live' ? `${title}_实况${seq}` : `${title}_${seq}`;
    const files = g.type === 'live'
      ? [
        g.image ? { url: g.image, filename: `${base}_照片`, kind: 'image' } : null,
        g.video ? { url: g.video, filename: `${base}_视频`, kind: 'video' } : null
      ].filter(Boolean)
      : [{ url: g.image, filename: base, kind: 'image' }];

    try {
      for (const f of files) {
        $('dl-name').textContent = f.filename;
        $('dl-stat').textContent = '连接中…';
        await downloadOneMedia(f.url, f.filename, f.kind);
      }
      ok++;
      $('dl-bar').style.transform = `scaleX(${(i + 1) / groups.length})`;
    } catch (err) {
      const msg = tidyError(err);
      if (/已取消/.test(msg)) {
        cancelled = true;
        toast('已取消下载', 'info');
        break;
      }
      fail++;
      toast(`${g.type === 'live' ? '实况' : '图片'} ${seq} 下载失败：${msg}`, 'err', 4600);
    }
  }

  state.media.busy = false;
  // 只有当前展示的仍是本组媒体下载时才回收界面；若中途发起了视频下载（state.dl 已易主），不覆盖它
  if (state.dl && state.dl.owner === 'media') {
    state.dl = null;
    $('dl-cancel').hidden = true;
  }
  $('media-all').disabled = false;

  if (ok) $('dl-reveal').hidden = false;

  const summary = cancelled
    ? `已取消 · 已完成 ${ok}/${groups.length}`
    : `已下载 ${ok}/${groups.length}${fail ? ` · 失败 ${fail}` : ''}`;
  // 这一组媒体下载结束了，同样收起进度条，只留结论
  progress.classList.add('is-done');
  $('dl-stat').textContent = '';
  if (state.dl && state.dl.owner === 'media') {
    $('dl-hint').textContent = summary;
    if (ok && !cancelled) toast(summary, fail ? 'info' : 'ok');
  } else if (ok && !cancelled) {
    toast(summary, fail ? 'info' : 'ok');
  }
}

/* ---------------- 批量任务 ---------------- */
function batchStats() {
  $('stat-done').textContent = state.batch.done;
  $('stat-ok').textContent = state.batch.ok;
  $('stat-skip').textContent = state.batch.skip;
  $('stat-fail').textContent = state.batch.fail;
  $('stat-total').textContent = state.batch.total || '—';
  const percent = state.batch.total ? Math.min(100, (state.batch.done / state.batch.total) * 100) : 0;
  $('batch-bar').style.transform = `scaleX(${percent / 100})`;
}

function resetBatch() {
  state.batch = { total: 0, done: 0, ok: 0, skip: 0, fail: 0, errorFile: null, running: true };
  batchStats();
  $('batch-errorfile').hidden = true;
  $('batch-reveal').hidden = true;
  $('batch-console').innerHTML = '';
}

function appendLog(consoleId, line, level) {
  const box = $(consoleId);
  if (box.querySelector('.dim') && box.children.length === 1) box.innerHTML = '';
  const span = document.createElement('div');
  span.className = level || 'info';
  span.textContent = line;
  box.appendChild(span);
  while (box.children.length > 900) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}

async function startBatch() {
  const txt = $('batch-file').textContent;
  if (!txt || txt === '未选择 TXT 文件') {
    toast('请先选择短链 TXT 文件', 'err');
    return;
  }
  const opts = {
    txt,
    outDir: state.config.batchOutDir,
    max: Number($('batch-max').value) || 0,
    delay: Number($('batch-delay').value) || 0,
    force: $('batch-force').checked
  };

  resetBatch();
  $('batch-start').disabled = true;
  $('batch-stop').disabled = false;
  $('batch-status').textContent = '正在启动…';

  try {
    await window.sv.startBatch(opts);
    toast('批量任务已启动', 'ok');
  } catch (err) {
    state.batch.running = false;
    $('batch-start').disabled = false;
    $('batch-stop').disabled = true;
    $('batch-status').textContent = '启动失败';
    toast(tidyError(err), 'err');
  }
}

async function stopBatch() {
  try {
    await window.sv.cancelTask();
    toast('正在停止任务…', 'info');
  } catch (err) {
    toast(tidyError(err), 'err');
  }
}

/* ---------------- 加速下载（通用文件直链，v1.12） ---------------- */
const FDL_STATUS = {
  probe: { label: '解析文件名', cls: 'soft' },
  queued: { label: '排队中', cls: 'soft' },
  active: { label: '下载中', cls: 'live' },
  done: { label: '已完成', cls: 'ok' },
  skip: { label: '已跳过', cls: 'warn' },
  fail: { label: '失败', cls: 'err' },
  cancel: { label: '已取消', cls: 'soft' }
};

function fdlEnsureRow(item) {
  $('fdl-list-card').hidden = false;
  $('fdl-empty').hidden = true;
  let row = document.getElementById(`fdl-item-${item.id}`);
  if (row) return row;
  row = document.createElement('div');
  row.className = 'fdl-item';
  row.id = `fdl-item-${item.id}`;
  row.innerHTML = [
    '<div class="fdl-top">',
    '  <span class="fdl-name ellipsis"></span>',
    '  <span class="badge fdl-state">排队中</span>',
    '</div>',
    '<div class="progress fdl-track"><i></i></div>',
    '<div class="fdl-bottom">',
    '  <span class="hint fdl-info mono">—</span>',
    '  <div class="row gap8">',
    '    <button class="mini fdl-cancel">取消</button>',
    '    <button class="mini fdl-reveal" hidden>打开</button>',
    '  </div>',
    '</div>',
    '<div class="hint fdl-err" hidden></div>'
  ].join('\n');
  row.querySelector('.fdl-cancel').addEventListener('click', () => {
    window.sv.filedlCancel(item.id);
  });
  row.querySelector('.fdl-reveal').addEventListener('click', () => {
    const cur = state.filedl.items.get(item.id);
    if (cur && cur.path) window.sv.reveal(cur.path);
  });
  $('fdl-list').appendChild(row);
  return row;
}

function fdlPaint(row, item) {
  const st = FDL_STATUS[item.status] || FDL_STATUS.queued;
  const nameEl = row.querySelector('.fdl-name');
  nameEl.textContent = item.name || item.url;
  nameEl.title = item.url;
  const stateEl = row.querySelector('.fdl-state');
  const liveConn = item.status === 'active' && item.connectionsUsed ? ` · ${item.connectionsUsed} 线程` : '';
  stateEl.textContent = st.label + liveConn;
  stateEl.className = `badge fdl-state ${st.cls}`;

  // 进度条只在真正传输时出现：结束后收起，避免停在 100% 或半格让人误判状态
  const track = row.querySelector('.fdl-track');
  const transferring = item.status === 'active';
  track.hidden = !transferring;
  if (transferring) {
    if (!item.total) track.classList.add('indeterminate');
    else {
      track.classList.remove('indeterminate');
      track.querySelector('i').style.transform = `scaleX(${Math.min(1, (item.percent || 0) / 100)})`;
    }
  }

  const info = row.querySelector('.fdl-info');
  if (item.status === 'active') {
    const totalPart = item.total ? ` / ${fmtBytes(item.total)}` : '';
    const eta = item.total && item.speed ? fmtEta((item.total - item.received) / item.speed) : '';
    const bits = [`${fmtBytes(item.received)}${totalPart}`, `${fmtBytes(item.speed)}/s`];
    if (eta) bits.push(`剩 ${eta}`);
    info.textContent = bits.join(' · ');
  } else if (item.status === 'done') {
    const bits = [fmtBytes(item.total)];
    if (item.resumed) bits.push('已续传');
    if (item.connectionsUsed > 1) bits.push(`${item.connectionsUsed} 线程`);
    info.textContent = bits.join(' · ');
  } else if (item.status === 'probe') {
    info.textContent = '正在从响应头推导文件名…';
  } else {
    info.textContent = '';
  }

  row.querySelector('.fdl-cancel').hidden = !['probe', 'queued', 'active'].includes(item.status);
  row.querySelector('.fdl-reveal').hidden = !(item.status === 'done' && item.path);
  const errEl = row.querySelector('.fdl-err');
  if (item.error && ['fail', 'cancel', 'skip'].includes(item.status)) {
    errEl.textContent = item.error;
    errEl.classList.toggle('is-err', item.status === 'fail');
    errEl.hidden = false;
  } else {
    errEl.hidden = true;
  }

  const values = [...state.filedl.items.values()];
  state.filedl.running = values.some((it) => ['probe', 'queued', 'active'].includes(it.status));
  $('fdl-stop').disabled = !state.filedl.running;
}

// item 与 progress 两条 IPC 通道都推完整 item，统一从这里合并；只在状态跃迁时弹 toast
function fdlHandleEvent(item) {
  if (!item || !item.id || typeof window.sv.filedlCancel !== 'function') return;
  const prev = state.filedl.items.get(item.id);
  const prevStatus = prev ? prev.status : null;
  state.filedl.items.set(item.id, item);
  fdlPaint(fdlEnsureRow(item), item);
  dockSyncFdl(item);
  if (item.status !== prevStatus) {
    if (item.status === 'done') toast(`下载完成 · ${item.name}（${fmtBytes(item.total)}）`, 'ok');
    if (item.status === 'fail') toast(`${item.name}：${item.error}`, 'err', 5200);
  }
}

async function startFileDl() {
  const lines = $('fdl-input').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const links = [];
  for (const line of lines) {
    const m = line.match(/https?:\/\/[^\s"'<>]+/i);
    if (m) links.push(m[0].replace(/['"，。；,.;]+$/, ''));
  }
  if (!links.length) {
    toast('每行需要一条 http(s) 文件直链', 'err');
    return;
  }
  try {
    const res = await window.sv.filedlStart({
      urls: links,
      outDir: state.config.fileOutDir || state.config.outDir,
      referer: $('fdl-referer').value.trim(),
      filename: links.length === 1 ? $('fdl-name').value.trim() : '',
      force: $('fdl-force').checked
    });
    $('fdl-input').value = '';
    $('fdl-name').value = '';
    toast(`已加入 ${res.count} 条加速下载任务`, 'ok');
  } catch (err) {
    toast(tidyError(err), 'err', 5200);
  }
}

async function pasteIntoFdl() {
  try {
    const text = await window.sv.readClipboard();
    if (!text || !text.trim()) {
      toast('剪切板是空的', 'err');
      return;
    }
    $('fdl-input').value = text.trim();
    toast('已读取剪切板内容', 'ok');
  } catch (err) {
    toast(tidyError(err), 'err');
  }
}

function clearFdl() {
  if (state.filedl.running) {
    toast('还有任务在进行，先「全部取消」再清空', 'info');
    return;
  }
  state.filedl.items.clear();
  $('fdl-list').innerHTML = '';
  $('fdl-list-card').hidden = true;
  $('fdl-empty').hidden = false;
}

async function restoreFdl() {
  if (typeof window.sv.filedlSnapshot !== 'function') return;
  try {
    const snap = await window.sv.filedlSnapshot();
    if (Array.isArray(snap)) snap.forEach(fdlHandleEvent);
  } catch { /* 窗口刚启动时主进程还没准备好就忽略 */ }
}

/* ---------------- 收藏夹 ---------------- */
async function startFav() {
  const folders = $('fav-input').value.split(/[\s,，]+/).map((s) => s.trim()).filter(Boolean);
  if (!folders.length) {
    toast('请填写收藏夹链接或 ID', 'err');
    return;
  }

  state.favFiles = [];
  $('fav-results').hidden = true;
  $('fav-file-list').innerHTML = '';
  $('fav-console').innerHTML = '';
  $('fav-start').disabled = true;
  $('fav-stop').disabled = false;
  $('fav-hint').textContent = '正在抓取…';

  try {
    await window.sv.startFav({
      folders,
      outDir: state.config.favOutDir,
      withTitle: $('fav-title').checked,
      sessdata: $('fav-sessdata').value.trim(),
      delay: 0.5
    });
    toast('收藏夹抓取已启动', 'ok');
  } catch (err) {
    $('fav-start').disabled = false;
    $('fav-stop').disabled = true;
    $('fav-hint').textContent = '启动失败';
    toast(tidyError(err), 'err');
  }
}

function addFavFile(file) {
  state.favFiles.push(file);
  $('fav-results').hidden = false;

  const row = document.createElement('div');
  row.className = 'fav-file';

  const main = document.createElement('div');
  main.className = 'f-main';
  const name = document.createElement('div');
  name.className = 'f-name';
  name.textContent = file.path.split(/[\\/]/).pop();
  const sub = document.createElement('div');
  sub.className = 'f-sub';
  sub.textContent = `${file.count} 条短链 · ${file.path}`;
  main.appendChild(name);
  main.appendChild(sub);

  const open = document.createElement('button');
  open.className = 'mini';
  open.textContent = '打开目录';
  open.addEventListener('click', () => window.sv.reveal(file.path));

  const send = document.createElement('button');
  send.className = 'mini';
  send.textContent = '送入批量下载';
  send.addEventListener('click', async () => {
    $('batch-file').textContent = file.path;
    $('batch-file').title = file.path;
    await patchConfig({ lastBatchFile: file.path });
    go('batch');
    toast('已填入批量下载列表', 'ok');
  });

  row.appendChild(main);
  row.appendChild(open);
  row.appendChild(send);
  $('fav-file-list').appendChild(row);
  bindSprings(row);
}

/* ---------------- 手机下载（局域网） ---------------- */
function lanConfig() {
  return (state.config && state.config.lan) || { enabled: false, port: 8765 };
}

async function refreshLan() {
  let st = null;
  try {
    st = await window.sv.lanStatus();
  } catch {
    st = null;
  }
  renderLan(st || { running: false, port: 0, urls: [] });
}

function renderLan(st) {
  state.lan = st;
  const cfg = lanConfig();
  $('lan-toggle').checked = !!st.running;
  $('lan-port').value = String(st.port || cfg.port || 8765);

  if (st.running) {
    $('lan-status').textContent = `运行中 · 端口 ${st.port} · ${st.urls.length} 个可用地址`;
  } else if (cfg.enabled) {
    $('lan-status').textContent = '未开启（保存的配置已启用，可能是端口被占用，换个端口重试）';
  } else {
    $('lan-status').textContent = '未开启';
  }

  $('lan-addr-card').hidden = !st.running || !st.urls.length;
  const box = $('lan-urls');
  box.innerHTML = '';
  (st.urls || []).forEach((url) => {
    const row = document.createElement('div');
    row.className = 'lan-url';

    const addr = document.createElement('span');
    addr.className = 'addr';
    addr.textContent = url;

    const btn = document.createElement('button');
    btn.className = 'mini';
    btn.textContent = '复制';
    btn.addEventListener('click', async () => {
      await window.sv.copyText(url);
      toast('访问地址已复制', 'ok');
    });

    row.appendChild(addr);
    row.appendChild(btn);
    box.appendChild(row);
  });
  bindSprings(box);
}

async function toggleLan(next) {
  $('lan-toggle').disabled = true;
  try {
    if (next) {
      const port = Number($('lan-port').value) || 8765;
      const st = await window.sv.lanStart({ port });
      await patchConfig({ lan: { enabled: true, port: st.port } });
      renderLan(st);
      toast(`手机下载已开启：${st.urls[0] || ''}`, 'ok', 4000);
    } else {
      const st = await window.sv.lanStop();
      await patchConfig({ lan: { enabled: false } });
      renderLan(st);
      toast('手机下载服务已关闭', 'ok');
    }
  } catch (err) {
    $('lan-toggle').checked = !next;
    toast(tidyError(err), 'err', 4600);
    await refreshLan();
  } finally {
    $('lan-toggle').disabled = false;
  }
}

async function applyLanPort() {
  const port = Number($('lan-port').value);
  if (!(port >= 1024 && port <= 65535)) {
    toast('端口范围 1024 – 65535', 'err');
    return;
  }
  if (state.lan && state.lan.running) {
    try {
      await window.sv.lanStop();
      const st = await window.sv.lanStart({ port });
      await patchConfig({ lan: { enabled: true, port: st.port } });
      renderLan(st);
      toast(`已切换到端口 ${st.port}`, 'ok');
    } catch (err) {
      toast(tidyError(err), 'err', 4600);
      await refreshLan();
    }
    return;
  }
  await patchConfig({ lan: { enabled: false, port } });
  $('lan-port').value = String(port);
  toast('端口已保存，开启服务后生效', 'ok');
}

/* ---------------- 外观 / 壁纸 ---------------- */
function currentTheme() {
  return (state.config && state.config.theme) || { wallpaper: 'system', blur: 18, custom: '' };
}

function presetUrl(id) {
  const preset = WALLPAPERS.find((w) => w.id === id);
  return preset && preset.file ? new URL(preset.file, location.href).href : null;
}

function applyTheme() {
  const theme = currentTheme();
  const id = theme.wallpaper || 'system';
  const app = $('app');
  const wp = $('wallpaper');

  let url = null;
  if (id === 'custom') url = state.customWall;
  else url = presetUrl(id);

  if (url) {
    wp.style.backgroundImage = `url("${url}")`;
    app.classList.add('wall-active');
  } else {
    wp.style.backgroundImage = '';
    app.classList.remove('wall-active');
  }

  const blur = Math.max(0, Math.min(40, Number(theme.blur) || 0));
  document.documentElement.style.setProperty('--wall-blur', `${blur}px`);
  $('wall-blur').value = String(blur);
  $('wall-blur').style.setProperty('--fill', `${(blur / 40) * 100}%`);
  $('wall-blur-val').textContent = `${blur} px`;

  const preset = WALLPAPERS.find((w) => w.id === id);
  $('wall-name').textContent = id === 'custom' ? '本地图片' : (preset ? preset.name : '系统渐变');

  renderWallGrid();
}

function wallTile(label, active, imageUrl) {
  const tile = document.createElement('div');
  tile.className = `wall-tile${active ? ' active' : ''}`;
  if (imageUrl) tile.style.backgroundImage = `url("${imageUrl}")`;
  const name = document.createElement('div');
  name.className = 'wt-name';
  name.textContent = label;
  tile.appendChild(name);
  return tile;
}

function renderWallGrid() {
  const grid = $('wall-grid');
  const theme = currentTheme();
  grid.innerHTML = '';

  WALLPAPERS.forEach((w) => {
    const tile = wallTile(w.name, theme.wallpaper === w.id, w.file ? new URL(w.file, location.href).href : null);
    if (w.id === 'system') tile.classList.add('system');
    tile.addEventListener('click', () => chooseWallpaper(w.id));
    grid.appendChild(tile);
  });

  const custom = document.createElement('div');
  custom.className = `wall-tile custom${state.customWall ? ' has-image' : ''}${theme.wallpaper === 'custom' ? ' active' : ''}`;
  if (state.customWall) custom.style.backgroundImage = `url("${state.customWall}")`;

  const label = document.createElement('div');
  label.className = 'wt-name';
  if (!state.customWall) {
    const ico = document.createElement('span');
    ico.className = 'ico';
    ico.style.setProperty('--ico', `url("${ICON('image')}")`);
    label.appendChild(ico);
  }
  const text = document.createElement('span');
  text.textContent = state.customWall ? '本地图片' : '选择本地图片';
  label.appendChild(text);
  custom.appendChild(label);
  custom.addEventListener('click', pickCustomWallpaper);
  grid.appendChild(custom);
}

async function chooseWallpaper(id) {
  if (id === 'custom' && !state.customWall) {
    await pickCustomWallpaper();
    return;
  }
  await patchConfig({ theme: Object.assign({}, currentTheme(), { wallpaper: id }) });
  applyTheme();
  toast('背景已更新', 'ok', 1600);
}

async function pickCustomWallpaper() {
  try {
    const res = await window.sv.pickWallpaper();
    if (!res) return;
    state.customWall = res.dataUrl;
    await patchConfig({
      theme: Object.assign({}, currentTheme(), { wallpaper: 'custom', custom: res.path })
    });
    applyTheme();
    toast('已应用本地背景', 'ok');
  } catch (err) {
    toast(tidyError(err), 'err', 4200);
  }
}

function bindAppearance() {
  const slider = $('wall-blur');
  slider.addEventListener('input', (e) => {
    const v = Number(e.target.value) || 0;
    document.documentElement.style.setProperty('--wall-blur', `${v}px`);
    e.target.style.setProperty('--fill', `${(v / 40) * 100}%`);
    $('wall-blur-val').textContent = `${v} px`;
  });
  slider.addEventListener('change', (e) => {
    patchConfig({ theme: Object.assign({}, currentTheme(), { blur: Number(e.target.value) || 0 }) });
  });

  $('wall-custom').addEventListener('click', pickCustomWallpaper);

  $('close-tray').addEventListener('change', async (e) => {
    await patchConfig({ closeToTray: e.target.checked });
    toast(e.target.checked ? '关闭窗口后将收进托盘' : '关闭窗口将直接退出', 'ok', 2400);
  });

  $('clip-watch').addEventListener('change', async (e) => {
    const on = e.target.checked;
    try {
      await window.sv.setClipboardWatch(on);
      state.config.clipboardWatch = on;
    } catch {
      await patchConfig({ clipboardWatch: on });
    }
    toast(on ? '后台已开始监听剪贴板链接' : '已关闭剪贴板监听', on ? 'ok' : 'info', 2400);
  });

  $('api-base').addEventListener('change', async () => {
    const value = $('api-base').value.trim();
    await patchConfig({ apiBase: value });
    toast('解析服务地址已更新', 'ok');
  });
}

/* ---------------- 任务管理 ---------------- */
const TASK_STATUS = {
  ok: { label: '成功', icon: 'check' },
  fail: { label: '失败', icon: 'warn' },
  skip: { label: '跳过', icon: 'stop' },
  retrying: { label: '重解析中', icon: 'refresh' }
};

function fmtTaskTime(ts) {
  const d = new Date(ts || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function applyTaskStats() {
  const s = state.tasks.stats || {};
  $('task-total').textContent = s.total || 0;
  $('task-ok').textContent = s.ok || 0;
  $('task-fail').textContent = s.fail || 0;
  $('task-retrying').textContent = s.retrying || 0;
  $('task-skip').textContent = s.skip || 0;

  const failCount = s.fail || 0;
  const canRun = failCount > 0 && !state.reparsing;
  $('tasks-reparse-label').textContent = failCount ? `一键重解析 (${failCount})` : '一键重解析';
  $('tasks-reparse').disabled = !canRun;
  $('tasks-reparse').querySelector('.spinner').hidden = !state.reparsing;
}

function makeIcon(name) {
  const ico = document.createElement('span');
  ico.className = 'ico';
  ico.style.setProperty('--ico', `url("${ICON(name)}")`);
  return ico;
}

function renderTaskList() {
  const box = $('task-list');
  const filter = state.taskFilter;
  const items = state.tasks.items.filter((it) => filter === 'all' || it.status === filter);
  box.innerHTML = '';

  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'task-empty';
    empty.appendChild(makeIcon('check'));
    const line = document.createElement('div');
    line.textContent = filter === 'fail' ? '没有失败的任务' : '还没有任务记录';
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = '批量下载或重新解析后，结果会自动出现在这里';
    empty.appendChild(line);
    empty.appendChild(hint);
    box.appendChild(empty);
    return;
  }

  items.forEach((it) => {
    const meta = TASK_STATUS[it.status] || TASK_STATUS.fail;
    const row = document.createElement('div');
    row.className = 'task-row';

    const badge = document.createElement('div');
    badge.className = `t-badge ${it.status}`;
    badge.appendChild(makeIcon(meta.icon));

    const main = document.createElement('div');
    main.className = 't-main';

    const title = document.createElement('div');
    title.className = 't-title';
    title.textContent = it.title || it.link || '未命名任务';
    title.title = title.textContent;

    const sub = document.createElement('div');
    sub.className = 't-sub';
    const source = it.source === 'reparse' ? '重新解析' : '批量下载';
    sub.textContent = `${fmtTaskTime(it.at)} · ${source} · ${meta.label}${it.attempts > 1 ? ` · 第 ${it.attempts} 次` : ''}`;

    main.appendChild(title);
    main.appendChild(sub);

    if (it.link) {
      const link = document.createElement('div');
      link.className = 't-sub';
      link.textContent = it.link;
      main.appendChild(link);
    }
    if (it.status === 'fail' && it.message) {
      const msg = document.createElement('div');
      msg.className = 't-msg';
      msg.textContent = it.message;
      main.appendChild(msg);
    }

    const actions = document.createElement('div');
    actions.className = 't-actions';
    if (it.link) {
      const copy = document.createElement('button');
      copy.className = 'mini';
      copy.textContent = '复制';
      copy.addEventListener('click', async () => {
        await window.sv.copyText(it.link);
        toast('链接已复制', 'ok', 1600);
      });
      actions.appendChild(copy);
    }
    if (it.status === 'fail' && it.link) {
      const retry = document.createElement('button');
      retry.className = 'mini';
      retry.textContent = '重试';
      retry.addEventListener('click', () => reparseTasks({ links: [it.link] }));
      actions.appendChild(retry);
    }

    row.appendChild(badge);
    row.appendChild(main);
    if (actions.children.length) row.appendChild(actions);
    box.appendChild(row);
  });

  bindSprings(box);
}

async function loadTasks() {
  try {
    const data = await window.sv.listTasks();
    state.tasks = data;
    applyTaskStats();
    renderTaskList();
  } catch (err) {
    toast(tidyError(err), 'err');
  }
}

async function reparseTasks(payload) {
  if (state.reparsing) return;
  state.reparsing = true;
  applyTaskStats();
  try {
    const res = await window.sv.reparseTasks(payload || {});
    toast(`已开始重新解析 ${res.count} 条任务`, 'ok');
    await loadTasks();
  } catch (err) {
    state.reparsing = false;
    toast(tidyError(err), 'err', 4400);
  } finally {
    applyTaskStats();
  }
}

/* ---------------- 服务看护 ---------------- */
function setCompBadge(id, up, textOn = '在线', textOff = '离线') {
  const el = $(id);
  el.textContent = up ? textOn : textOff;
  el.classList.toggle('on', !!up);
  el.classList.toggle('off', !up);
}

function renderStatus(s) {
  const workersUp = s.workers.filter((w) => w.up).length;
  const online = s.api;

  const pillDot = $('status-dot');
  pillDot.classList.toggle('on', online);
  pillDot.classList.toggle('off', !online);
  $('status-text').textContent = online ? '服务在线' : '服务离线';

  $('hero-dot').classList.toggle('on', online);
  $('hero-dot').classList.toggle('off', !online);
  $('hero-title').textContent = online ? '服务运行中' : '服务未运行';
  $('hero-sub').textContent = `127.0.0.1:8080 · PHP ${workersUp}/6 · ${s.nginx ? 'nginx 在线' : 'nginx 离线'}`;
  $('hero-time').textContent = `更新于 ${fmtTime(s.at)}`;

  $('worker-grid').innerHTML = '';
  s.workers.forEach((w) => {
    const el = document.createElement('div');
    el.className = `worker ${w.up ? 'up' : ''}`;
    const dot = document.createElement('span');
    dot.className = 'w-dot';
    const label = document.createElement('span');
    label.textContent = `:${w.port}`;
    el.appendChild(dot);
    el.appendChild(label);
    $('worker-grid').appendChild(el);
  });

  setCompBadge('comp-nginx', s.nginx);
  setCompBadge('comp-watchdog', s.watchdog, '运行中', '未运行');
  setCompBadge('comp-api', s.api);
}

async function refreshStatus() {
  try {
    const s = await window.sv.serviceStatus();
    state.status = s;
    renderStatus(s);
  } catch (err) {
    $('status-text').textContent = '检测失败';
  }
}

async function serviceAction(action) {
  try {
    const res = await window.sv.serviceAction(action);
    toast(res.message || '操作完成', 'ok');
    await sleep(1300);
    await refreshStatus();
  } catch (err) {
    toast(tidyError(err), 'err');
  }
}

async function loadLogs(name) {
  if (!name) return;
  state.logTab = name;
  document.querySelectorAll('#log-tabs button').forEach((b) => {
    b.classList.toggle('active', b.dataset.log === name);
  });
  try {
    const res = await window.sv.serviceLogs(name);
    const box = $('svc-console');
    box.textContent = res.lines.length ? res.lines.join('\n') : '（日志为空）';
    box.scrollTop = box.scrollHeight;
    $('log-path').textContent = res.file;
  } catch (err) {
    $('svc-console').textContent = tidyError(err);
  }
}

/* ---------------- 事件绑定 ---------------- */
function bindEvents() {
  // 窗口
  $('win-close').addEventListener('click', () => window.sv.close());
  $('win-min').addEventListener('click', () => window.sv.minimize());
  $('win-max').addEventListener('click', () => window.sv.toggleMax());
  document.querySelector('.titlebar').addEventListener('dblclick', (e) => {
    if (e.target.closest('.lights') || e.target.closest('.status-pill')) return;
    window.sv.toggleMax();
  });

  // 导航
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => go(btn.dataset.page));
  });
  document.querySelectorAll('.tool-card[data-page]').forEach((card) => {
    card.addEventListener('click', () => go(card.dataset.page));
  });
  $('status-pill').addEventListener('click', () => go('service'));

  // 输入
  $('link-input').addEventListener('input', (e) => {
    renderPlatformChips(e.target.value);
    hideClipTip();
  });
  $('link-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) doParse();
  });
  $('paste-btn').addEventListener('click', () => readClipboardIntoInput());
  $('clip-fill').addEventListener('click', () => readClipboardIntoInput());
  $('clip-dismiss').addEventListener('click', () => {
    state.clipDismissed = true;
    hideClipTip();
  });
  $('clear-btn').addEventListener('click', () => {
    $('link-input').value = '';
    $('platform-chips').innerHTML = '';
    $('result-card').hidden = true;
    $('parse-empty').hidden = false;
    $('media-block').hidden = true;
    $('media-grid').innerHTML = '';
    state.parsed = null;
    state.videos = [];
    state.media.groups = [];
    state.lastSaved = null;
    state.qualities = [];
    state.qualityKey = '';
    $('quality-pick-wrap').hidden = true;
    $('quality-pick').innerHTML = '';
  });
  $('parse-btn').addEventListener('click', doParse);

  // 结果操作
  $('copy-link').addEventListener('click', async () => {
    const text = $('result-link').textContent;
    if (!text) return;
    try {
      await window.sv.copyText(text);
      toast('直链已复制', 'ok');
    } catch (err) {
      toast(tidyError(err), 'err');
    }
  });
  $('pick-dir').addEventListener('click', async () => {
    const dir = await window.sv.pickDir({ defaultPath: state.config.outDir });
    if (!dir) return;
    await patchConfig({ outDir: dir });
    $('out-dir-label').textContent = dir;
  });
  $('download-btn').addEventListener('click', doDownload);
  $('quality-pick').addEventListener('change', async (e) => {
    state.qualityKey = e.target.value;
    const q = currentQuality();
    const url = (q && q.url) || (state.parsed && state.parsed.url) || '';
    if (url) {
      $('result-link').textContent = url;
      $('result-link').title = url;
    }
    await patchConfig({ download: { quality: state.qualityKey } });
    if (!q) return;
    const msg = q.key === 'original'
      ? '已切到原画 · 最清晰，体积也最大'
      : `已切到 ${q.label}${q.size ? ` · 预计 ${q.estimated ? '约 ' : ''}${fmtBytes(q.size)}` : ''}`;
    toast(msg, 'ok', 2600);
  });
  $('dl-conn').addEventListener('change', async (e) => {
    const n = Number(e.target.value);
    await patchConfig({ download: { connections: n } });
    const msg = n === -1 ? '已设为自动：按保存磁盘的实测写入速度决定并发'
      : n === 0 ? '已关闭分片加速（单连接下载）'
        : `已固定 ${n} 线程 · 慢盘上手动拉高反而会变慢`;
    toast(msg, 'ok', 2600);
  });
  $('media-all').addEventListener('click', () => downloadMediaGroups(state.media.groups.slice()));
  $('dl-cancel').addEventListener('click', () => {
    if (state.dl) window.sv.cancelDownload(state.dl.taskId);
  });
  $('dl-reveal').addEventListener('click', () => {
    const target = (state.dl && state.dl.path) || state.lastSaved;
    if (target) window.sv.reveal(target);
  });

  // 批量
  $('batch-file-btn').addEventListener('click', async () => {
    const file = await window.sv.pickFile({ defaultPath: 'D:\\tools' });
    if (!file) return;
    $('batch-file').textContent = file;
    $('batch-file').title = file;
    await patchConfig({ lastBatchFile: file });
  });
  $('batch-dir-btn').addEventListener('click', async () => {
    const dir = await window.sv.pickDir({ defaultPath: state.config.batchOutDir });
    if (!dir) return;
    $('batch-dir').textContent = dir;
    await patchConfig({ batchOutDir: dir });
  });
  $('batch-start').addEventListener('click', startBatch);
  $('batch-stop').addEventListener('click', stopBatch);
  $('batch-clear').addEventListener('click', () => {
    $('batch-console').innerHTML = '<div class="dim">日志已清空</div>';
  });
  $('batch-reveal').addEventListener('click', () => window.sv.reveal(state.config.batchOutDir));
  $('batch-errorfile').addEventListener('click', () => {
    if (state.batch.errorFile) window.sv.reveal(state.batch.errorFile);
  });

  // 加速下载
  $('fdl-start').addEventListener('click', startFileDl);
  $('fdl-paste').addEventListener('click', pasteIntoFdl);
  $('fdl-clear').addEventListener('click', clearFdl);
  $('fdl-stop').addEventListener('click', async () => {
    try {
      await window.sv.filedlCancelAll();
      toast('已请求取消全部任务', 'info');
    } catch (err) {
      toast(tidyError(err), 'err');
    }
  });
  $('fdl-dir-btn').addEventListener('click', async () => {
    const dir = await window.sv.pickDir({ defaultPath: state.config.fileOutDir || state.config.outDir });
    if (!dir) return;
    await patchConfig({ fileOutDir: dir });
    $('fdl-dir').textContent = dir;
  });
  if (typeof window.sv.onFileDlItem === 'function') window.sv.onFileDlItem(fdlHandleEvent);
  if (typeof window.sv.onFileDlProgress === 'function') window.sv.onFileDlProgress(fdlHandleEvent);
  ['batch-max', 'batch-delay'].forEach((id) => {
    $(id).addEventListener('change', () => {
      patchConfig({
        max: Number($('batch-max').value) || 0,
        delay: Number($('batch-delay').value) || 0
      });
    });
  });
  $('batch-force').addEventListener('change', () => patchConfig({ force: $('batch-force').checked }));

  // 收藏夹
  $('fav-dir-btn').addEventListener('click', async () => {
    const dir = await window.sv.pickDir({ defaultPath: state.config.favOutDir });
    if (!dir) return;
    $('fav-dir').textContent = dir;
    $('fav-dir').title = dir;
    await patchConfig({ favOutDir: dir });
  });
  $('fav-start').addEventListener('click', startFav);
  $('fav-stop').addEventListener('click', stopBatch);
  $('fav-title').addEventListener('change', () => patchConfig({ withTitle: $('fav-title').checked }));
  $('fav-sessdata').addEventListener('change', () => patchConfig({ sessdata: $('fav-sessdata').value.trim() }));
  $('fav-clear').addEventListener('click', () => {
    $('fav-console').innerHTML = '<div class="dim">日志已清空</div>';
  });

  // 服务
  $('svc-refresh').addEventListener('click', async () => {
    await refreshStatus();
    toast('状态已刷新', 'ok', 1600);
  });
  $('svc-start').addEventListener('click', () => serviceAction('start'));
  $('svc-stop').addEventListener('click', () => serviceAction('stop'));
  $('svc-watchdog').addEventListener('click', () => serviceAction('watchdog'));
  $('log-refresh').addEventListener('click', () => loadLogs(state.logTab));
  document.querySelectorAll('#log-tabs button').forEach((b) => {
    b.addEventListener('click', () => loadLogs(b.dataset.log));
  });

  // 手机下载（局域网）
  $('lan-refresh').addEventListener('click', async () => {
    await refreshLan();
    toast('状态已刷新', 'ok', 1600);
  });
  $('lan-toggle').addEventListener('change', (e) => toggleLan(e.target.checked));
  $('lan-apply').addEventListener('click', applyLanPort);

  // 任务管理
  document.querySelectorAll('#task-filter button').forEach((b) => {
    b.addEventListener('click', () => {
      state.taskFilter = b.dataset.filter;
      document.querySelectorAll('#task-filter button').forEach((x) => {
        x.classList.toggle('active', x === b);
      });
      renderTaskList();
    });
  });
  $('tasks-reparse').addEventListener('click', () => reparseTasks({}));
  $('tasks-clear').addEventListener('click', async () => {
    try {
      state.tasks = await window.sv.clearTasks();
      applyTaskStats();
      renderTaskList();
      toast('任务记录已清空', 'ok');
    } catch (err) {
      toast(tidyError(err), 'err');
    }
  });

  // 快捷键
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && (e.key === 'V' || e.key === 'v')) {
      e.preventDefault();
      if (state.page === 'filedl') pasteIntoFdl();
      else readClipboardIntoInput();
    }
  });

  // 主进程事件
  window.sv.onNavigate((p) => {
    if (p && p.page) go(p.page);
  });

  window.sv.onConfigChanged((c) => {
    if (!c) return;
    state.config = c;
    applyConfig();
  });

  // 进度既驱动解析页当前任务，也驱动「并行任务」小窗里的后台任务
  window.sv.onDownloadProgress((p) => {
    if (p && p.taskId && state.dock.rows.has(`parse:${p.taskId}`)) {
      dockSet(`parse:${p.taskId}`, {
        received: p.received || 0,
        total: p.total || 0,
        speed: p.speed || 0,
        percent: p.percent == null ? null : p.percent,
        note: ''
      });
    }
    if (!state.dl || p.taskId !== state.dl.taskId) return;
    queueProgressPaint(p);
  });

  if (typeof window.sv.onDownloadState === 'function') {
    window.sv.onDownloadState((p) => {
      if (!p || !p.taskId) return;
      const key = `parse:${p.taskId}`;
      if (p.phase === 'start') {
        dockStart(key, {
          source: 'parse',
          id: p.taskId,
          name: p.name || '视频',
          status: 'active',
          percent: null,
          received: 0,
          total: p.total || 0,
          speed: 0,
          path: '',
          error: '',
          note: ''
        });
        return;
      }
      const row = state.dock.rows.get(key);
      if (!row) return;
      dockEnd(key, {
        status: p.ok ? 'done' : (/已取消/.test(String(p.error || '')) ? 'cancel' : 'fail'),
        percent: 100,
        received: p.bytes || row.received,
        total: p.bytes || row.total,
        path: p.path || '',
        error: p.ok ? '' : (p.error || '下载失败')
      });
    });
  }

  // 断线重连：主进程重新解析后给一条临时状态，别让界面看起来「卡住了」
  if (typeof window.sv.onDownloadNotice === 'function') {
    window.sv.onDownloadNotice((p) => {
      if (!p || !p.taskId) return;
      if (state.dl && state.dl.taskId === p.taskId) $('dl-stat').textContent = p.text;
      const key = `parse:${p.taskId}`;
      if (state.dock.rows.has(key)) dockSet(key, { note: p.text });
    });
  }

  window.sv.onTaskLog((p) => {
    const consoleId = p.type === 'fav' ? 'fav-console' : 'batch-console';
    appendLog(consoleId, p.line, p.level);
  });

  window.sv.onTaskEvent((ev) => {
    if (ev.type === 'batch') handleBatchEvent(ev);
    if (ev.type === 'fav') handleFavEvent(ev);
  });

  // 批量下载的实时速度：多条并行时事件很密，同样用 rAF 合并
  let batchFrame = null;
  let batchPending = null;
  if (typeof window.sv.onBatchProgress === 'function') {
    window.sv.onBatchProgress((p) => {
      batchPending = p;
      if (batchFrame) return;
      batchFrame = requestAnimationFrame(() => {
        batchFrame = null;
        const data = batchPending;
        batchPending = null;
        if (!data) return;
        const totalPart = data.total ? ` / ${fmtBytes(data.total)}` : '';
        const eta = data.total && data.speed ? fmtEta((data.total - data.received) / data.speed) : '';
        const bits = [`[${data.no}/${data.itemTotal}]`, `${fmtBytes(data.received)}${totalPart}`, `${fmtBytes(data.speed)}/s`];
        if (eta) bits.push(`剩 ${eta}`);
        if (data.connections) bits.push(`${data.connections} 线程`);
        $('batch-live').textContent = bits.join(' · ');
      });
    });
  }

  window.sv.onTasksChanged((data) => {
    state.tasks = data;
    applyTaskStats();
    renderTaskList();
  });

  window.sv.onTaskDone((p) => {
    const isFav = p.type === 'fav';
    if (isFav) {
      $('fav-start').disabled = false;
      $('fav-stop').disabled = true;
      $('fav-hint').textContent = p.cancelled ? '已停止' : '抓取结束，结果可直接送入批量下载';
    } else {
      state.batch.running = false;
      state.reparsing = false;
      applyTaskStats();
      loadTasks();
      $('batch-start').disabled = false;
      $('batch-stop').disabled = true;
      if (!p.cancelled) {
        $('batch-status').textContent = `已结束 · 成功 ${state.batch.ok} / 跳过 ${state.batch.skip} / 失败 ${state.batch.fail}`;
        if (state.batch.total) $('batch-bar').style.transform = 'scaleX(1)';
        toast('批量任务结束', 'ok');
      } else {
        $('batch-status').textContent = '已停止';
      }
    }
  });

  // 窗口重新获得焦点时检查剪切板
  window.addEventListener('focus', () => {
    if (state.page !== 'parse' || state.clipDismissed) return;
    checkClipboardHint();
  });
}

function handleBatchEvent(ev) {
  if (ev.kind === 'total') {
    state.batch.total = ev.total;
    $('batch-status').textContent = `共 ${ev.total} 条，准备开始…`;
    batchStats();
    return;
  }
  if (ev.kind === 'item') {
    state.batch.done = Math.max(state.batch.done + 1, ev.no || 0);
    if (ev.status === 'ok') state.batch.ok++;
    if (ev.status === 'skip') state.batch.skip++;
    if (ev.status === 'fail') state.batch.fail++;
    if (ev.total) state.batch.total = ev.total;
    batchStats();
    const label = ev.status === 'ok' ? `完成 ${ev.title || ''}${ev.size ? ` · ${ev.size} MB` : ''}`
      : ev.status === 'skip' ? `跳过（已存在）${ev.title || ''}`
        : `失败：${ev.message || ''}`;
    $('batch-status').textContent = `[${ev.no}/${ev.total}] ${label}`;
    return;
  }
  if (ev.kind === 'summary') {
    state.batch.ok = ev.ok;
    state.batch.skip = ev.skip;
    state.batch.fail = ev.fail;
    state.batch.done = ev.ok + ev.skip + ev.fail;
    batchStats();
    $('batch-status').textContent = `完成 · 成功 ${ev.ok} / 跳过 ${ev.skip} / 失败 ${ev.fail}`;
    return;
  }
  if (ev.kind === 'errorFile') {
    state.batch.errorFile = ev.path;
    $('batch-errorfile').hidden = false;
    $('batch-reveal').hidden = false;
  }
}

function handleFavEvent(ev) {
  if (ev.kind === 'file') {
    addFavFile({ path: ev.path, count: ev.count });
    toast(`已生成 ${ev.count} 条短链`, 'ok');
    $('fav-hint').textContent = `生成文件：${ev.path}`;
  }
  if (ev.kind === 'fail') {
    toast(`收藏夹抓取失败：${ev.message}`, 'err', 4600);
  }
  if (ev.kind === 'mediaId') {
    $('fav-hint').textContent = `已确认 media_id = ${ev.id}，开始抓取…`;
  }
}

/* ---------------- 游戏启动器（PCL / Axolotl） ---------------- */
const LAUNCHER_VIEWS = [
  { key: 'pcl', page: 'minecraft', state: 'pcl-state', launch: 'pcl-launch', folder: 'pcl-folder' },
  { key: 'axolotl', page: 'axolotl', state: 'axo-state', launch: 'axo-launch', folder: 'axo-folder' }
];

async function refreshLauncher(view) {
  const el = $(view.state);
  if (!el) return;
  try {
    const s = await window.sv.launcherStatus(view.key);
    el.textContent = s.installed ? (s.running ? '启动器运行中' : '已就绪') : '首次启动时自动安装';
  } catch {
    el.textContent = '状态未知';
  }
}

function bindLaunchers() {
  LAUNCHER_VIEWS.forEach((view) => {
    const launchBtn = $(view.launch);
    const folderBtn = $(view.folder);
    if (launchBtn) {
      launchBtn.addEventListener('click', async () => {
        launchBtn.disabled = true;
        try {
          const r = await window.sv.launcherLaunch(view.key);
          if (r.ok) toast(r.running ? '启动器已在运行' : '正在启动启动器', 'ok', 2400);
          else toast(r.msg || '启动失败', 'err', 3200);
        } catch (e) {
          toast(String(e && e.message ? e.message : e), 'err', 3200);
        } finally {
          launchBtn.disabled = false;
          refreshLauncher(view);
        }
      });
    }
    if (folderBtn) {
      folderBtn.addEventListener('click', async () => {
        try {
          const r = await window.sv.launcherOpenFolder(view.key);
          if (!r.ok && r.msg) toast(r.msg, 'err', 3000);
        } catch { /* 忽略 */ }
      });
    }
    refreshLauncher(view);
  });
}

/* ---------------- 关机清理（v1.16） ---------------- */
const scState = { task: null, admin: null, timer: null, busy: false };

function scFormat(seconds) {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

function scRenderState() {
  const el = $('sc-state');
  const btn = $('sc-cancel');
  el.classList.remove('ok', 'err', 'warn');
  if (!scState.task) {
    el.textContent = '未设置定时任务';
    btn.disabled = true;
    return;
  }
  const left = Math.max(0, Math.round((scState.task.deadline - Date.now()) / 1000));
  const action = scState.task.mode === 'r' ? '重启' : '关机';
  el.innerHTML = `已安排 <b>${action}</b>，剩余 <b>${scFormat(left)}</b>　目标 ${new Date(scState.task.deadline).toLocaleTimeString('zh-CN', { hour12: false })}`;
  btn.disabled = false;
}

async function refreshShutdown() {
  try {
    const res = await window.sv.scStatus();
    scState.admin = res.admin;
    scState.task = res.task;
    $('sc-admin').textContent = res.admin ? '已具备管理员权限，操作直接生效' : '权限不足时会弹一次 UAC';
    scRenderState();
  } catch (err) {
    $('sc-admin').textContent = tidyError(err);
  }
}

/** 二次确认：首次点击改成确认文案，4 秒内再点一次才执行 */
function scArm(btn, confirmText, run) {
  if (btn.dataset.armed === '1') {
    clearTimeout(Number(btn.dataset.timer || 0));
    btn.dataset.armed = '';
    btn.textContent = btn.dataset.label;
    btn.classList.remove('danger');
    run();
    return;
  }
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.dataset.armed = '1';
  btn.textContent = confirmText;
  btn.classList.add('danger');
  btn.dataset.timer = String(setTimeout(() => {
    btn.dataset.armed = '';
    btn.textContent = btn.dataset.label;
    btn.classList.remove('danger');
  }, 4000));
}

function scItems() {
  const items = [];
  if ($('sc-user-tmp').checked) items.push('userTmp');
  if ($('sc-sys-tmp').checked) items.push('sysTmp');
  if ($('sc-recycle').checked) items.push('recycle');
  return items;
}

function scShowSizes(res) {
  const fmtDir = (data) => (data ? `${fmtBytes(data.bytes)} · ${data.files} 个文件` : '未选中');
  $('sc-user-size').textContent = fmtDir(res.items.userTmp);
  $('sc-sys-size').textContent = fmtDir(res.items.sysTmp);
  const recycle = res.items.recycle;
  $('sc-recycle-size').textContent = recycle
    ? `${recycle.count} 项 · ${fmtBytes(recycle.bytes || 0)}`
    : '未选中';
}

async function scScan(quiet = false) {
  if (scState.busy) return;
  const items = scItems();
  if (!items.length) {
    toast('请至少选择一项', 'warn');
    return;
  }
  scState.busy = true;
  $('sc-scan').disabled = true;
  $('sc-scan-note').textContent = '扫描中…';
  if (!quiet) $('sc-result').textContent = '';
  try {
    const res = await window.sv.scScan(items);
    scShowSizes(res);
    let total = 0;
    if (res.items.userTmp) total += res.items.userTmp.bytes;
    if (res.items.sysTmp) total += res.items.sysTmp.bytes;
    if (res.items.recycle) total += res.items.recycle.bytes || 0;
    $('sc-scan-note').textContent = `可清理约 ${fmtBytes(total)}`;
  } catch (err) {
    $('sc-scan-note').textContent = '';
    toast(tidyError(err), 'err');
  } finally {
    scState.busy = false;
    $('sc-scan').disabled = false;
  }
}

async function scClean() {
  if (scState.busy) return;
  const items = scItems();
  if (!items.length) {
    toast('请至少选择一项', 'warn');
    return;
  }
  scState.busy = true;
  $('sc-clean').disabled = true;
  $('sc-result').classList.remove('ok', 'err', 'warn');
  $('sc-result').textContent = '清理中…';
  let cleaned = false;
  try {
    const res = await window.sv.scClean(items);
    const parts = [
      `释放 <b>${fmtBytes(res.freed)}</b>`,
      `删除 ${res.deleted} 项`,
      res.failed ? `跳过 ${res.failed} 个被占用文件` : '无占用跳过'
    ];
    if (res.skipped.some((s) => s.key === 'sysTmp')) parts.push('系统临时目录需管理员，已跳过');
    $('sc-result').innerHTML = parts.join('　·　');
    $('sc-result').classList.add(res.failed ? 'warn' : 'ok');
    toast('清理完成', 'ok');
    cleaned = true;
  } catch (err) {
    $('sc-result').textContent = tidyError(err);
    $('sc-result').classList.add('err');
    toast(tidyError(err), 'err');
  } finally {
    scState.busy = false;
    $('sc-clean').disabled = false;
  }
  // 静默刷新剩余空间，不清掉刚写的清理结果
  if (cleaned) scScan(true);
}

function bindShutdown() {
  $('sc-start').addEventListener('click', () => {
    const value = Number($('sc-value').value);
    if (!Number.isFinite(value) || value <= 0) {
      toast('请输入大于 0 的时间', 'err');
      return;
    }
    const unit = Number($('sc-unit').value);
    const mode = $('sc-mode').value;
    const seconds = Math.round(value * unit);
    const action = mode === 'r' ? '重启' : '关机';
    scArm($('sc-start'), `确认${action}`, async () => {
      $('sc-start').disabled = true;
      try {
        const res = await window.sv.scSchedule({ seconds, mode });
        scState.task = res.task;
        scState.admin = res.admin;
        scRenderState();
        if (res.elevated) {
          $('sc-admin').textContent = '已通过 UAC 提权执行';
          toast(`已安排 ${seconds} 秒后${action}（UAC 提权）`, 'ok');
        } else {
          $('sc-admin').textContent = '已具备管理员权限，操作直接生效';
          toast(`已安排 ${seconds} 秒后${action}`, 'ok');
        }
      } catch (err) {
        toast(tidyError(err), 'err');
      } finally {
        $('sc-start').disabled = false;
      }
    });
  });

  $('sc-cancel').addEventListener('click', async () => {
    $('sc-cancel').disabled = true;
    try {
      const res = await window.sv.scCancel();
      scState.task = null;
      if (res && res.elevated) $('sc-admin').textContent = '已通过 UAC 提权执行';
      scRenderState();
      $('sc-state').classList.add('ok');
      $('sc-state').textContent = '已取消定时任务（shutdown -a）';
      toast('已取消定时任务', 'ok');
    } catch (err) {
      $('sc-state').textContent = tidyError(err);
      $('sc-state').classList.add('err');
    }
  });

  $('sc-scan').addEventListener('click', scScan);
  $('sc-clean').addEventListener('click', () => {
    scArm($('sc-clean'), '确认清理', scClean);
  });

  scState.timer = setInterval(() => {
    if (state.page === 'shutdown') scRenderState();
  }, 1000);
}

/* ---------------- 评论弹幕（v1.18 独立页） ---------------- */
const cmtState = { data: null, busy: false, list: [], dm: [] };

function fmtLikes(n) {
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')}万`;
  return String(n);
}

/** 认出链接所属平台，只用于界面提示，真正分派在主进程 */
function cmtDetect(text) {
  const s = String(text || '');
  if (/bilibili\.com|b23\.tv|BV[0-9A-Za-z]{10}/i.test(s) || /(?:^|[^0-9a-zA-Z])av\d{1,12}/i.test(s)) {
    return { key: 'bilibili', name: 'B站' };
  }
  if (/douyin\.com|iesdouyin\.com|v\.douyin/i.test(s)) {
    return { key: 'douyin', name: '抖音' };
  }
  return { key: '', name: '未识别' };
}

function cmtSetHint(text, cls) {
  const hint = $('cmt-hint');
  hint.textContent = text || '';
  hint.classList.remove('err');
  if (cls) hint.classList.add(cls);
}

function cmtRenderComments() {
  const wrap = $('cmt-list');
  wrap.innerHTML = '';
  if (!cmtState.list.length) {
    wrap.innerHTML = '<div class="cmt-loading">这条视频暂时没有可读的评论</div>';
    return;
  }
  cmtState.list.forEach((c, i) => {
    const row = document.createElement('div');
    row.className = 'cmt-item';

    const rank = document.createElement('span');
    rank.className = 'cmt-rank';
    rank.textContent = String(i + 1);

    const body = document.createElement('div');
    body.className = 'cmt-body';

    const head = document.createElement('div');
    head.className = 'cmt-line';
    const nick = document.createElement('b');
    nick.textContent = c.nick || '匿名用户';
    const likes = document.createElement('span');
    likes.className = 'cmt-likes';
    likes.textContent = `${fmtLikes(c.digg)} 赞`;
    head.appendChild(nick);
    head.appendChild(likes);
    if (c.ip) {
      const ip = document.createElement('span');
      ip.className = 'cmt-ip';
      ip.textContent = c.ip;
      head.appendChild(ip);
    }

    const text = document.createElement('div');
    text.className = 'cmt-text';
    text.textContent = c.text;

    body.appendChild(head);
    body.appendChild(text);

    if (c.replies || (c.reply && c.reply.length)) {
      const sub = document.createElement('div');
      sub.className = 'cmt-sub';
      const first = (c.reply || [])[0];
      sub.textContent = first
        ? `${first.nick}：${first.text}` + (c.replies > 1 ? `　等 ${c.replies} 条回复` : '')
        : `${c.replies} 条回复`;
      body.appendChild(sub);
    }

    row.appendChild(rank);
    row.appendChild(body);
    wrap.appendChild(row);
  });
}

function cmtFmtTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

const DM_MODES = { 1: '滚动', 2: '滚动', 3: '滚动', 4: '底部', 5: '顶部' };

function cmtRenderDanmaku() {
  const wrap = $('cmt-dm-list');
  wrap.innerHTML = '';
  if (!cmtState.dm.length) {
    wrap.innerHTML = '<div class="cmt-loading">这条视频没有取到弹幕（可能是关闭弹幕或接口超时）</div>';
    return;
  }
  // 2000 条全铺成 DOM 会明显拖慢滚动，留个上限并在末尾说明
  const MAX_DOM = 800;
  const shown = cmtState.dm.slice(0, MAX_DOM);
  shown.forEach((d) => {
    const row = document.createElement('div');
    row.className = 'dm-item';

    const t = document.createElement('span');
    t.className = 'dm-time';
    t.textContent = cmtFmtTime(d.t);

    const mode = document.createElement('span');
    mode.className = 'dm-mode';
    mode.textContent = DM_MODES[d.mode] || '滚动';

    const text = document.createElement('span');
    text.className = 'dm-text';
    text.textContent = d.text;

    row.appendChild(t);
    row.appendChild(mode);
    row.appendChild(text);
    if (d.count > 1) {
      const cnt = document.createElement('span');
      cnt.className = 'dm-count';
      cnt.textContent = `×${d.count}`;
      row.appendChild(cnt);
    }
    wrap.appendChild(row);
  });

  if (cmtState.dm.length > MAX_DOM) {
    const more = document.createElement('div');
    more.className = 'cmt-loading';
    more.textContent = `仅显示前 ${MAX_DOM} 条，共 ${cmtState.dm.length} 条（复制弹幕可拿全量）`;
    wrap.appendChild(more);
  }
}

function cmtPlainComments() {
  const d = cmtState.data;
  const total = d ? `${d.platformName}热评 · 共 ${d.commentTotal} 条评论，按点赞排序\n\n` : '';
  return total + cmtState.list.map((c, i) => {
    const ip = c.ip ? `（${c.ip}）` : '';
    return `${i + 1}. ${c.nick || '匿名'}${ip} · ${c.digg} 赞\n${c.text}`;
  }).join('\n\n');
}

function cmtPlainDanmaku() {
  return cmtState.dm.map((x) => `[${cmtFmtTime(x.t)}] ${x.text}`).join('\n');
}

async function cmtRun() {
  if (cmtState.busy) return;
  const raw = ($('cmt-input').value || '').trim() || state.parseText || '';
  if (!raw) {
    cmtSetHint('先粘贴抖音或 B 站链接', 'err');
    return;
  }

  const plat = cmtDetect(raw);
  const limit = Number($('cmt-limit').value) || 20;
  const maxPages = Number($('cmt-pages').value) || 4;
  const danmakuLimit = Number($('cmt-dm-limit').value) || 500;

  cmtState.busy = true;
  cmtState.data = null;
  cmtState.list = [];
  cmtState.dm = [];
  $('cmt-run').disabled = true;
  $('cmt-copy').disabled = true;
  $('cmt-copy-dm').disabled = true;
  $('cmt-result').hidden = false;
  $('cmt-platform').textContent = plat.name;
  $('cmt-vtitle').textContent = '';
  $('cmt-meta').textContent = '';
  $('cmt-cmt-count').textContent = '';
  $('cmt-dm-count').textContent = '';
  $('cmt-dm-col').hidden = plat.key !== 'bilibili';
  $('cmt-list').innerHTML = plat.key === 'bilibili'
    ? '<div class="cmt-loading">正在取视频信息、评论与弹幕…</div>'
    : '<div class="cmt-loading">正在翻评论区…首次要等浏览器窗口热起来，约 3~6 秒</div>';
  $('cmt-dm-list').innerHTML = '';
  cmtSetHint('抓取中…');

  try {
    const res = await window.sv.commentsFetch({
      text: raw,
      limit,
      maxPages,
      danmakuLimit
    });
    cmtState.data = res;
    cmtState.list = res.comments || [];
    cmtState.dm = res.danmaku || [];

    $('cmt-platform').textContent = res.platformName || plat.name;
    $('cmt-vtitle').textContent = res.title || '';
    $('cmt-vtitle').title = res.title || '';
    $('cmt-cmt-count').textContent = cmtState.list.length ? `前 ${cmtState.list.length} 条` : '';

    cmtRenderComments();

    if (res.platform === 'bilibili') {
      $('cmt-dm-col').hidden = false;
      cmtRenderDanmaku();
      $('cmt-dm-count').textContent = res.danmakuTotal ? `共 ${res.danmakuTotal} 条` : '';
    } else {
      $('cmt-dm-col').hidden = true;
    }

    const parts = [`共 ${res.commentTotal} 条评论`];
    if (!res.limited) parts.push(`翻 ${res.pages} 页取 ${res.scanned} 条`);
    if (res.danmakuTotal) parts.push(`弹幕 ${res.danmakuTotal} 条`);
    parts.push(`用时 ${(res.ms / 1000).toFixed(1)}s`);
    $('cmt-meta').textContent = parts.join(' · ');

    if (res.commentError) cmtSetHint('评论：' + res.commentError, 'err');
    else if (res.danmakuError) cmtSetHint('弹幕：' + res.danmakuError, 'err');
    else if (res.limited) cmtSetHint('B站未登录只放前 3 条热门评论；配置 SESSDATA 后才能翻页（弹幕不受影响）', 'err');
    else cmtSetHint('');

    $('cmt-copy').disabled = !cmtState.list.length;
    $('cmt-copy-dm').disabled = !cmtState.dm.length;
    $('cmt-copy-dm').hidden = res.platform !== 'bilibili';
  } catch (err) {
    $('cmt-list').innerHTML = '';
    $('cmt-result').hidden = false;
    cmtSetHint(tidyError(err), 'err');
    $('cmt-meta').textContent = '';
  } finally {
    cmtState.busy = false;
    $('cmt-run').disabled = false;
  }
}

/** 从解析页的「评论弹幕」按钮跳过来时，把链接带进输入框 */
function cmtOnEnter(prefill) {
  const input = $('cmt-input');
  if (prefill && !input.value.trim()) input.value = prefill;
  if (!input.value.trim() && state.parseText) input.value = state.parseText;
  const plat = cmtDetect(input.value);
  $('cmt-platform').textContent = plat.name;
  if (!input.value.trim()) input.focus();
}

function bindComments() {
  const btn = $('cmt-btn');
  if (btn) {
    btn.addEventListener('click', () => {
      go('comments');
      cmtOnEnter(($('link-input').value || '').trim() || state.parseText || '');
    });
  }
  const paste = $('cmt-paste');
  if (paste) {
    paste.addEventListener('click', async () => {
      try {
        const txt = await window.sv.readClipboard();
        if (txt) $('cmt-input').value = String(txt).trim();
      } catch (err) {
        toast(tidyError(err), 'err');
      }
    });
  }
  $('cmt-input').addEventListener('input', () => {
    const plat = cmtDetect($('cmt-input').value);
    $('cmt-platform').textContent = plat.name;
  });
  $('cmt-run').addEventListener('click', cmtRun);
  $('cmt-input').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      cmtRun();
    }
  });
  $('cmt-copy').addEventListener('click', async () => {
    if (!cmtState.list.length) return;
    try {
      await window.sv.copyText(cmtPlainComments());
      toast('已复制评论', 'ok');
    } catch (err) {
      toast(tidyError(err), 'err');
    }
  });
  $('cmt-copy-dm').addEventListener('click', async () => {
    if (!cmtState.dm.length) return;
    try {
      await window.sv.copyText(cmtPlainDanmaku());
      toast('已复制弹幕', 'ok');
    } catch (err) {
      toast(tidyError(err), 'err');
    }
  });
}

/* ---------------- 启动 ---------------- */
async function init() {
  initClipboardBridge();
  try {
    state.config = await window.sv.getConfig();
  } catch {
    state.config = {};
  }
  applyConfig();
  const savedConn = Number((state.config.download && state.config.download.connections));
  $('dl-conn').value = String([-1, 0, 4, 8, 16].includes(savedConn) ? savedConn : -1);
  bindEvents();
  bindAppearance();
  bindLaunchers();
  bindSprings();
  bindDock();
  bindVzip();
  bindShutdown();
  bindComments();

  const theme = currentTheme();
  if (theme.wallpaper === 'custom' && theme.custom) {
    state.customWall = await window.sv.readWallpaper(theme.custom);
    if (!state.customWall) {
      await patchConfig({ theme: Object.assign({}, theme, { wallpaper: 'system' }) });
    }
  }
  applyTheme();
  loadTasks();
  refreshLan();
  restoreFdl();
  restoreDock();

  refreshStatus();
  checkClipboardHint();
  setInterval(refreshStatus, 20000);
  setInterval(() => {
    if (state.page === 'service') loadLogs(state.logTab);
  }, 4000);
}

init();
