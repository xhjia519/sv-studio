'use strict';

const fs = require('fs');
const path = require('path');

const LIMIT = 800;

function emptyStats() {
  return { total: 0, ok: 0, skip: 0, fail: 0, retrying: 0 };
}

class TaskStore {
  constructor(file) {
    this.file = file;
    this.items = [];
    this._load();
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(raw)) this.items = raw.filter((x) => x && typeof x === 'object');
    } catch {
      this.items = [];
    }
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.items, null, 2), 'utf8');
    } catch (err) {
      console.error('保存任务记录失败', err);
    }
  }

  _key(item) {
    return item.link ? `l:${item.link}` : `t:${item.title || ''}`;
  }

  stats() {
    const s = emptyStats();
    for (const it of this.items) {
      s.total++;
      if (s[it.status] !== undefined) s[it.status]++;
    }
    return s;
  }

  list(filter) {
    let items = this.items;
    if (filter === 'fail') items = items.filter((i) => i.status === 'fail');
    if (filter === 'ok') items = items.filter((i) => i.status === 'ok');
    return { items: items.slice(0, 500), stats: this.stats() };
  }

  listAll() {
    return { items: this.items.slice(0, 500), stats: this.stats() };
  }

  add(payload) {
    const item = {
      id: payload.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      link: payload.link || '',
      title: payload.title || payload.link || '未命名',
      status: payload.status || 'fail',
      message: payload.message || '',
      size: payload.size || 0,
      source: payload.source || 'batch',
      at: payload.at || Date.now(),
      attempts: 1
    };

    const key = this._key(item);
    const idx = this.items.findIndex((i) => this._key(i) === key);
    if (idx >= 0) {
      const old = this.items[idx];
      item.id = old.id;
      item.attempts = (old.attempts || 1) + 1;
      this.items.splice(idx, 1);
    }
    this.items.unshift(item);
    if (this.items.length > LIMIT) this.items.length = LIMIT;
    this._save();
    return item;
  }

  markRetrying(links) {
    const set = new Set(links);
    let n = 0;
    for (const it of this.items) {
      if (it.status === 'fail' && it.link && set.has(it.link)) {
        it.status = 'retrying';
        it.message = '重新解析中…';
        n++;
      }
    }
    if (n) this._save();
    return n;
  }

  failByLink(link, message) {
    const it = this.items.find((i) => i.link === link);
    if (!it) return false;
    it.status = 'fail';
    it.message = message || '解析失败';
    it.at = Date.now();
    this._save();
    return true;
  }

  finishRetrying(ok) {
    let changed = false;
    for (const it of this.items) {
      if (it.status === 'retrying') {
        it.status = ok ? 'ok' : 'fail';
        if (!ok && !it.message) it.message = '重新解析后仍失败，请查看运行日志';
        if (ok) it.message = '';
        it.at = Date.now();
        changed = true;
      }
    }
    if (changed) this._save();
    return changed;
  }

  failedLinks() {
    const seen = new Set();
    const out = [];
    for (const it of this.items) {
      if (it.status === 'fail' && it.link && !seen.has(it.link)) {
        seen.add(it.link);
        out.push(it.link);
      }
    }
    return out;
  }

  removeByLink(link) {
    const before = this.items.length;
    this.items = this.items.filter((i) => i.link !== link);
    if (before !== this.items.length) this._save();
  }

  clear() {
    this.items = [];
    this._save();
  }
}

module.exports = { TaskStore };
