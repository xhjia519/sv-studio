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
  filedl: { items: new Map(), running: false }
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
  $('download-btn').disabled = false;
  $('download-btn').hidden = !(data.url || state.videos.length);
  $('out-dir-label').textContent = state.config.outDir;

  renderMedia(data);
}

function currentVideo() {
  if (state.videos.length > 1) {
    const i = Number($('video-select').value) || 0;
    const v = state.videos[i];
    if (v) return { url: v.url, title: v.title || state.parsed.title, index: i + 1 };
  }
  if (state.parsed) {
    return {
      url: state.parsed.url || (state.videos[0] && state.videos[0].url),
      title: state.parsed.title,
      index: state.videos.length === 1 ? 1 : 0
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
  $('dl-track').classList.remove('indeterminate');
  resetProgressBar();
  $('dl-name').textContent = video.title || 'video.mp4';
  $('dl-stat').textContent = '连接中…';
  $('dl-hint').textContent = `保存到 ${state.config.outDir}`;
  $('dl-cancel').hidden = false;
  $('dl-reveal').hidden = true;
  $('download-btn').disabled = true;
  if (hadRunning) toast('上一个任务已转入后台继续下载，完成 / 失败都会弹提示', 'info');

  const filename = video.index ? `${video.title || 'video'}_P${video.index}` : (video.title || 'video');

  try {
    const res = await window.sv.download({
      url: video.url,
      outDir: state.config.outDir,
      filename,
      connections: dlConnections(),
      taskId
    });
    state.lastSaved = res.path;
    if (state.dl && state.dl.taskId === taskId) {
      state.dl.path = res.path;
      $('dl-bar').style.transform = 'scaleX(1)';
      $('dl-hint').textContent = `已保存 · ${res.path}`;
      $('dl-reveal').hidden = false;
    }
    const connInfo = res.connections ? ` · ${res.connections} 线程` : '';
    toast(`下载完成 · ${fmtBytes(res.bytes)}${connInfo}`, 'ok');
    if (res.diskMbps && res.diskMbps < 3.5) {
      toast(`保存盘写入只有 ${res.diskMbps} MB/s，换到本机固态盘会明显更快`, 'info', 6000);
    }
  } catch (err) {
    const msg = tidyError(err);
    if (/已取消/.test(msg)) {
      if (state.dl && state.dl.taskId === taskId) {
        $('dl-hint').textContent = '下载已取消 · 再次点击「下载视频」可断点续传';
      }
      toast('已取消下载', 'info');
    } else {
      if (state.dl && state.dl.taskId === taskId) {
        $('dl-hint').textContent = msg;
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

  const track = row.querySelector('.fdl-track');
  if (item.status === 'active' && !item.total) track.classList.add('indeterminate');
  else {
    track.classList.remove('indeterminate');
    track.querySelector('i').style.transform = `scaleX(${Math.min(1, (item.percent || 0) / 100)})`;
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

  window.sv.onDownloadProgress((p) => {
    if (!state.dl || p.taskId !== state.dl.taskId) return;
    queueProgressPaint(p);
  });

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

  refreshStatus();
  checkClipboardHint();
  setInterval(refreshStatus, 20000);
  setInterval(() => {
    if (state.page === 'service') loadLogs(state.logTab);
  }, 4000);
}

init();
