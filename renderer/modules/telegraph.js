/* XMAX · 中文标准电码转换（独立模块，数据表按需加载） */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const HAN = /\p{Script=Han}/u;

  const state = { mode: 'encode', standard: 'cn', sep: 'space', busy: false };
  const tables = { cn: null, tw: null };
  const reverse = { cn: null, tw: null };
  const pending = {};
  const STANDARD_NAME = { cn: '大陆标准', tw: '台港标准' };
  let bound = false;

  function notify(message, type) {
    if (typeof window.toast === 'function') window.toast(message, type || 'info', 3200);
    else console.warn('[电码]', message);
  }

  function setHint(text, mode) {
    const el = $('tg-table');
    if (!el) return;
    el.textContent = text;
    el.dataset.mode = mode || '';
  }

  function setBusy(busy) {
    const btn = $('tg-run');
    if (!btn) return;
    btn.disabled = busy;
    btn.textContent = busy ? '转换中…' : '开始转换';
  }

  function isHan(ch) {
    return HAN.test(ch);
  }

  function loadTable(standard) {
    if (tables[standard]) return Promise.resolve(tables[standard]);
    if (pending[standard]) return pending[standard];
    pending[standard] = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '../assets/telegraph/' + standard + '.js';
      script.async = true;
      script.onload = () => {
        const map = window.XMAX_TELEGRAPH && window.XMAX_TELEGRAPH[standard];
        if (!map) {
          delete pending[standard];
          reject(new Error('电码表内容缺失'));
          return;
        }
        tables[standard] = map;
        const rev = new Map();
        for (const [ch, code] of Object.entries(map)) {
          if (!rev.has(code)) rev.set(code, ch);
        }
        reverse[standard] = rev;
        resolve(map);
      };
      script.onerror = () => {
        delete pending[standard];
        reject(new Error('电码表文件加载失败'));
      };
      document.head.appendChild(script);
    });
    return pending[standard];
  }

  async function ensureTable(standard) {
    if (tables[standard]) {
      if (state.standard === standard) {
        setHint(STANDARD_NAME[standard] + ' · 收录 ' + Object.keys(tables[standard]).length + ' 字（标准电码本）', 'ok');
      }
      return tables[standard];
    }
    setHint('正在加载' + STANDARD_NAME[standard] + '电码表…', 'loading');
    const map = await loadTable(standard);
    if (state.standard === standard) {
      const count = Object.keys(map).length;
      setHint(STANDARD_NAME[standard] + ' · 收录 ' + count + ' 字（标准电码本）', 'ok');
    }
    return map;
  }

  function encode(text, standard, sep) {
    const map = tables[standard];
    const joiner = sep === 'none' ? '' : sep === 'line' ? '\n' : ' ';
    let out = '';
    let buffer = [];
    let han = 0;
    let converted = 0;
    const unknown = new Set();
    const pairs = [];

    const flush = () => {
      if (!buffer.length) return;
      out += buffer.join(joiner);
      buffer = [];
    };

    for (const ch of text) {
      if (ch === '\n') {
        flush();
        out += '\n';
        continue;
      }
      if (!isHan(ch)) {
        flush();
        out += ch;
        continue;
      }
      han += 1;
      const code = map[ch];
      if (code) {
        converted += 1;
        buffer.push(code);
        if (pairs.length < 500) pairs.push([ch, code]);
      } else {
        unknown.add(ch);
        buffer.push('0000');
      }
    }
    flush();

    return { text: out, han, converted, total: han, unknown: [...unknown], pairs };
  }

  function decode(text, standard) {
    const rev = reverse[standard];
    const normalized = text.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
    const unknown = [];
    const pairs = [];
    let converted = 0;

    const out = normalized.replace(/[ \t]*(\d{4})[ \t]*/g, (match, code) => {
      const ch = rev.get(code);
      if (ch) {
        converted += 1;
        if (pairs.length < 500) pairs.push([code, ch]);
        return ch;
      }
      unknown.push(code);
      return '[' + code + '?]';
    });

    return { text: out, han: converted, total: converted + unknown.length, converted, unknown, pairs };
  }

  function renderResult(res) {
    $('tg-output').value = res.text || '';
    const encodeMode = state.mode === 'encode';
    const stats = encodeMode
      ? '汉字 ' + res.han + ' 个 · 已转换 ' + res.converted + ' 个' + (res.unknown.length ? ' · 未收录 ' + res.unknown.length + ' 个' : '')
      : '识别电码 ' + res.converted + ' 个' + (res.unknown.length ? ' · 未收录 ' + res.unknown.length + ' 个' : '');
    $('tg-stats').textContent = stats;

    const warn = $('tg-warn');
    if (res.unknown.length) {
      warn.hidden = false;
      warn.textContent = '未收录' + (encodeMode ? '汉字（已用 0000 占位）：' : '电码（已保留原码并标记）：') + res.unknown.join('、');
    } else {
      warn.hidden = true;
      warn.textContent = '';
    }

    const card = $('tg-detail-card');
    const box = $('tg-detail');
    box.innerHTML = '';
    if (res.pairs.length) {
      const seen = new Set();
      for (const [from, to] of res.pairs) {
        const key = from + '>' + to;
        if (seen.has(key)) continue;
        seen.add(key);
        const chip = document.createElement('span');
        chip.className = 'tg-pair';
        const a = document.createElement('b');
        a.textContent = from;
        const b = document.createElement('i');
        b.textContent = to;
        chip.appendChild(a);
        chip.appendChild(b);
        box.appendChild(chip);
      }
      $('tg-detail-count').textContent = seen.size + ' 组（最多显示 500 组）';
      card.hidden = false;
    } else {
      card.hidden = true;
    }
  }

  async function run() {
    if (state.busy) return;
    const input = $('tg-input').value;
    if (!input.trim()) {
      notify('请输入要转换的内容', 'err');
      return;
    }
    state.busy = true;
    setBusy(true);
    try {
      await ensureTable(state.standard);
      const res = state.mode === 'encode'
        ? encode(input, state.standard, state.sep)
        : decode(input, state.standard);
      renderResult(res);
      notify('转换完成', 'ok', 1800);
    } catch (err) {
      notify('转换失败：' + (err && err.message ? err.message : err), 'err');
    } finally {
      state.busy = false;
      setBusy(false);
    }
  }

  function setMode(mode) {
    state.mode = mode;
    document.querySelectorAll('#tg-mode button').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    $('tg-input').placeholder = mode === 'encode'
      ? '输入汉字文本，支持多行批量转换，例如：中国电码测试'
      : '输入四位电码，支持空格、换行或连续数字，例如：0022 0948 7193 4316';
    $('tg-input').value = '';
    $('tg-output').value = '';
    $('tg-stats').textContent = '等待转换';
    $('tg-warn').hidden = true;
    $('tg-detail-card').hidden = true;
  }

  function bind() {
    if (bound) return;
    bound = true;

    $('tg-mode').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-mode]');
      if (!btn || btn.dataset.mode === state.mode) return;
      setMode(btn.dataset.mode);
    });

    $('tg-standard').addEventListener('change', async (e) => {
      state.standard = e.target.value;
      try {
        await ensureTable(state.standard);
      } catch (err) {
        notify('电码表加载失败：' + (err && err.message ? err.message : err), 'err');
      }
    });

    $('tg-sep').addEventListener('change', (e) => {
      state.sep = e.target.value;
    });

    $('tg-run').addEventListener('click', run);

    $('tg-clear').addEventListener('click', () => {
      $('tg-input').value = '';
      $('tg-output').value = '';
      $('tg-stats').textContent = '等待转换';
      $('tg-warn').hidden = true;
      $('tg-detail-card').hidden = true;
    });

    $('tg-swap').addEventListener('click', async () => {
      const output = $('tg-output').value;
      if (!output.trim()) {
        notify('还没有转换结果可以交换', 'err');
        return;
      }
      $('tg-input').value = output;
      setMode(state.mode === 'encode' ? 'decode' : 'encode');
      $('tg-input').value = output;
      await run();
    });

    $('tg-sample').addEventListener('click', () => {
      if (state.mode === 'encode') {
        $('tg-input').value = '中国电码测试\n你好，世界！';
      } else {
        $('tg-input').value = '0022 0948 7193 4316 3261 6107';
      }
    });

    $('tg-copy').addEventListener('click', async () => {
      const text = $('tg-output').value;
      if (!text) {
        notify('暂无可复制的结果', 'err');
        return;
      }
      try {
        if (window.sv && window.sv.copyText) await window.sv.copyText(text);
        else await navigator.clipboard.writeText(text);
        notify('已复制转换结果', 'ok', 1800);
      } catch (err) {
        notify('复制失败：' + (err && err.message ? err.message : err), 'err');
      }
    });

    $('tg-input').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        run();
      }
    });
  }

  async function activate() {
    bind();
    try {
      await ensureTable(state.standard);
    } catch (err) {
      setHint('电码表加载失败，请重试', 'err');
      notify('电码表加载失败：' + (err && err.message ? err.message : err), 'err');
    }
  }

  window.addEventListener('xmax:page', (e) => {
    if (e && e.detail && e.detail.page === 'telegraph') {
      activate().catch((err) => console.error('[电码]', err));
    }
  });

  window.XMAX_MODULES = window.XMAX_MODULES || {};
  window.XMAX_MODULES.telegraph = {
    activate,
    load: (standard) => ensureTable(standard || 'cn'),
    encode: (text, standard, sep) => encode(text, standard || 'cn', sep || 'space'),
    decode: (text, standard) => decode(text, standard || 'cn'),
    getState: () => Object.assign({}, state),
    run
  };
})();
