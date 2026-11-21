'use strict';

/**
 * 后台剪贴板监听：窗口在后台 / 托盘时，自动发现复制到的短视频分享链接。
 *
 * Windows 没有公开的「剪贴板变化」事件（Electron 也没有），只能定时轮询。
 * 900ms 一次 readText 的开销可以忽略，但足以做到「复制完链接切回来就已经在等你了」。
 */

const { clipboard } = require('electron');

const POLL_MS = 900;
const MAX_TEXT = 4000;
const URL_RE = /https?:\/\/[^\s"'<>]+/i;

// 顺序有意义：先匹配到的平台会作为提示文案
const PLATFORMS = [
  { name: '抖音', re: /(?:v\.douyin\.com|douyin\.com|iesdouyin\.com)/i },
  { name: '快手', re: /(?:v\.kuaishou\.com|kuaishou\.com|chenzhongtech\.com|gifshow\.com)/i },
  { name: '小红书', re: /(?:xhslink\.com|xiaohongshu\.com)/i },
  { name: '哔哩哔哩', re: /(?:b23\.tv|bilibili\.com|bili2233\.cn)/i },
  { name: '微博', re: /(?:weibo\.com|weibo\.cn|t\.cn)/i },
  { name: '视频号', re: /(?:weixin\.qq\.com\/sph|channels\.weixin\.qq\.com)/i }
];

function extractUrl(text) {
  if (!text) return '';
  const match = URL_RE.exec(text);
  if (!match) return '';
  return match[0].replace(/[，。；、）)\]】"'<>]+$/, '');
}

function platformOf(url) {
  if (!url) return '';
  for (const item of PLATFORMS) {
    if (item.re.test(url)) return item.name;
  }
  return '';
}

class ClipboardWatch {
  constructor(options) {
    const opts = options || {};
    this.onLink = typeof opts.onLink === 'function' ? opts.onLink : () => {};
    this.shouldNotify = typeof opts.shouldNotify === 'function' ? opts.shouldNotify : () => true;
    this.enabled = opts.enabled !== false;
    this.timer = null;
    this.lastText = null;
    this.handled = new Set();
  }

  start() {
    if (this.timer) return;
    // 启动时先把当前剪贴板记为「已见过」，避免一打开软件就弹上次复制的链接
    this.lastText = this.safeRead();
    this.timer = setInterval(() => this.tick(), POLL_MS);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  setEnabled(enabled) {
    this.enabled = enabled !== false;
    if (!this.enabled) this.handled.clear();
  }

  /** 用户已经处理过这条链接（点了下载 / 忽略），本次会话不再提示 */
  markHandled(text) {
    const key = String(text || '').trim();
    if (!key) return;
    this.handled.add(key);
    if (this.handled.size > 200) {
      // 简单的容量控制：Set 保留插入顺序，删掉最早的
      const first = this.handled.values().next();
      if (!first.done) this.handled.delete(first.value);
    }
  }

  /** 手动检查一次（托盘菜单「从剪贴板解析」用），忽略「是否在后台」的限制 */
  peek() {
    const text = this.safeRead();
    if (!text) return null;
    const url = extractUrl(text);
    if (!url) return null;
    const platform = platformOf(url);
    if (!platform) return null;
    return { text, url, platform };
  }

  safeRead() {
    try {
      const text = clipboard.readText();
      if (!text) return '';
      const trimmed = text.trim();
      return trimmed.length > MAX_TEXT ? trimmed.slice(0, MAX_TEXT) : trimmed;
    } catch {
      return '';
    }
  }

  tick() {
    if (!this.enabled) return;
    const text = this.safeRead();
    if (!text || text === this.lastText) return;

    const url = extractUrl(text);
    const platform = url ? platformOf(url) : '';
    if (!platform || this.handled.has(text)) {
      this.lastText = text;
      return;
    }

    // 用户在 XMAX 前台时先不打扰，但故意不推进 lastText：
    // 等他切到别的程序 / 收进托盘，这条链接还会被认出来并弹出确认。
    if (!this.shouldNotify()) return;

    this.lastText = text;
    this.markHandled(text);
    try {
      this.onLink({ text, url, platform, at: Date.now() });
    } catch (err) {
      console.error('剪贴板回调失败', err);
    }
  }
}

module.exports = { ClipboardWatch, extractUrl, platformOf, POLL_MS };
