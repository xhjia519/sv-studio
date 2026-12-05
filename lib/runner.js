'use strict';

const fs = require('fs');

const biliFav = require('./biliFav');
const batch = require('./batch');
const downloader = require('./downloader');
class Runner {
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.current = null;
    this.apiBase = hooks.apiBase || 'http://127.0.0.1:8080/api/sv.php';
  }

  describe() {
    if (!this.current) return { running: false };
    return {
      running: true,
      type: this.current.type,
      startedAt: this.current.startedAt
    };
  }

  setApiBase(apiBase) {
    if (apiBase) this.apiBase = apiBase;
  }

  _guard() {
    if (this.current) throw new Error('已有任务在运行，请等待完成或先停止');
  }

  _log(type, line, level = 'info') {
    if (this.hooks.onLog) this.hooks.onLog({ type, line, level, at: Date.now() });
  }

  _event(type, payload) {
    if (this.hooks.onEvent) this.hooks.onEvent(Object.assign({ type }, payload));
  }

  _levelOf(line) {
    if (/^\[汇总\]/.test(line)) return 'ok';
    if (/\[失败\]|错误|Error/.test(line)) return 'err';
    if (/\[警告\]|跳过|警告/.test(line)) return 'warn';
    if (/\[完成\]|完成|成功/.test(line)) return 'ok';
    return 'info';
  }

  _parse(type, line) {
    if (type === 'batch') {
      let m = line.match(/^\[批量\] 共 (\d+) 条/);
      if (m) {
        this._event('batch', { kind: 'total', total: Number(m[1]) });
        return;
      }
      m = line.match(/^\s*\[(\d+)\/(\d+)\] 完成 (.*?) -> ([\d.]+) MB/);
      if (m) {
        this._event('batch', {
          kind: 'item', status: 'ok',
          no: Number(m[1]), total: Number(m[2]), title: m[3], size: Number(m[4])
        });
        return;
      }
      m = line.match(/^\s*\[(\d+)\/(\d+)\] 跳过\(已存在\): (.*)$/);
      if (m) {
        this._event('batch', {
          kind: 'item', status: 'skip',
          no: Number(m[1]), total: Number(m[2]), title: m[3]
        });
        return;
      }
      m = line.match(/^\s*\[失败\] \[(\d+)\/(\d+)\] (.*?) => (.*)$/);
      if (m) {
        this._event('batch', {
          kind: 'item', status: 'fail',
          no: Number(m[1]), total: Number(m[2]), link: m[3], message: m[4]
        });
        return;
      }
      m = line.match(/^\[汇总\] 成功 (\d+) \/ 跳过 (\d+) \/ 失败 (\d+)/);
      if (m) {
        this._event('batch', {
          kind: 'summary',
          ok: Number(m[1]), skip: Number(m[2]), fail: Number(m[3])
        });
        return;
      }
      m = line.match(/^失败清单: (.+)$/);
      if (m) {
        this._event('batch', { kind: 'errorFile', path: m[1].trim() });
      }
      return;
    }

    if (type === 'fav') {
      let m = line.match(/^\[收藏夹\] (.+)$/);
      if (m) {
        this._event('fav', { kind: 'folder', raw: m[1] });
        return;
      }
      m = line.match(/media_id = (\d+)/);
      if (m) {
        this._event('fav', { kind: 'mediaId', id: m[1] });
      }
    }
  }

  startBatch(opts = {}) {
    const txt = String(opts.txt || '').trim();
    if (!txt) throw new Error('请先选择 TXT 列表文件');
    if (!fs.existsSync(txt)) throw new Error('TXT 文件不存在');

    const outDir = opts.outDir || 'D:\\Downloads';
    const api = opts.apiBase || this.apiBase;
    if (api) downloader.setApiBase(api);
    this._guard();

    const token = { aborted: false };
    const state = { type: 'batch', startedAt: Date.now(), cancelled: false, token };
    this.current = state;

    const log = (line, level) => {
      this._log('batch', line, level || this._levelOf(line));
      this._parse('batch', line);
    };

    batch.runBatch({
      txt,
      outDir,
      max: Number(opts.max) || 0,
      delay: Number.isNaN(Number(opts.delay)) ? 0 : Number(opts.delay),
      force: !!opts.force,
      noIndex: !!opts.noIndex,
      // v1.14：批量同样按用户选的画质取流，否则每条都下原画，几十条就是几个 GB
      quality: String(opts.quality || ''),
      signal: token,
      log,
      onItem: (item) => {
        if (item.status === 'ok') {
          this._event('batch', {
            kind: 'item', status: 'ok', no: item.no, total: item.total, title: item.title, size: item.size
          });
        } else if (item.status === 'skip') {
          this._event('batch', {
            kind: 'item', status: 'skip', no: item.no, total: item.total, title: item.title
          });
        } else {
          this._event('batch', {
            kind: 'item', status: 'fail', no: item.no, total: item.total, link: item.link, message: item.message
          });
        }
      },
      onProgress: (p) => {
        if (this.hooks.onProgress) this.hooks.onProgress(p);
      }
    }).then((result) => {
      this.current = null;
      if (result.cancelled) this._log('batch', '任务已被用户停止', 'warn');
      if (this.hooks.onDone) {
        this.hooks.onDone({ type: 'batch', code: result.cancelled ? 1 : 0, cancelled: result.cancelled, result });
      }
    }).catch((err) => {
      this.current = null;
      if (err && err.code === 'CANCELLED') {
        if (this.hooks.onDone) this.hooks.onDone({ type: 'batch', code: 1, cancelled: true });
        return;
      }
      this._log('batch', `[失败] ${err.message}`, 'err');
      if (this.hooks.onDone) this.hooks.onDone({ type: 'batch', code: 1, cancelled: false, error: err.message });
    });

    return { started: true, type: 'batch' };
  }

  startFav(opts = {}) {
    const folders = (Array.isArray(opts.folders) ? opts.folders : String(opts.folders || '').split(/\s+/))
      .map((s) => String(s).trim())
      .filter(Boolean);
    if (!folders.length) throw new Error('请填写收藏夹链接或 ID');
    this._guard();

    const token = { aborted: false };
    const state = { type: 'fav', startedAt: Date.now(), cancelled: false, token };
    this.current = state;

    const log = (line) => {
      this._log('fav', line, this._levelOf(line));
      this._parse('fav', line);
    };

    biliFav.run({
      folders,
      outDir: opts.outDir || '.',
      withTitle: !!opts.withTitle,
      sessdata: opts.sessdata || '',
      delay: Number(opts.delay) >= 0 ? Number(opts.delay) : 0.5,
      signal: token,
      log,
      onFile: (file) => this._event('fav', { kind: 'file', path: file.path, count: file.count })
    }).then((code) => {
      this.current = null;
      if (token.aborted) this._log('fav', '任务已被用户停止', 'warn');
      if (this.hooks.onDone) {
        this.hooks.onDone({ type: 'fav', code, cancelled: token.aborted });
      }
    }).catch((err) => {
      this.current = null;
      if (err && err.code === 'CANCELLED') {
        if (this.hooks.onDone) this.hooks.onDone({ type: 'fav', code: 1, cancelled: true });
        return;
      }
      this._log('fav', `[失败] ${err.message}`, 'err');
      this._event('fav', { kind: 'fail', message: err.message });
      if (this.hooks.onDone) {
        this.hooks.onDone({ type: 'fav', code: 1, cancelled: token.aborted });
      }
    });

    return { started: true, type: 'fav' };
  }

  cancelCurrent() {
    if (!this.current) return false;
    this.current.cancelled = true;
    if (this.current.token) {
      const token = this.current.token;
      token.aborted = true;
      if (token.reqs) {
        token.reqs.forEach((req) => {
          try { req.destroy(); } catch { /* ignore */ }
        });
      }
      return true;
    }
    return false;
  }

  cancelAll() {
    if (!this.current) return;
    this.current.cancelled = true;
    if (this.current.token) {
      const token = this.current.token;
      token.aborted = true;
      if (token.reqs) {
        token.reqs.forEach((req) => {
          try { req.destroy(); } catch { /* ignore */ }
        });
      }
    }
    this.current = null;
  }
}

module.exports = { Runner };
