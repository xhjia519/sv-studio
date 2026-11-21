/* XMAX · GeoGebra 数学工具（独立模块，通过 xmax:page 事件懒加载） */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const DEFAULTS = {
    appName: 'graphing',
    showAxes: true,
    showGrid: false,
    showMenuBar: false,
    showToolBar: true,
    showAlgebraInput: true
  };

  let cfg = Object.assign({}, DEFAULTS);
  let api = null;
  let ready = false;
  let bound = false;
  let configLoaded = false;
  let scriptPromise = null;
  let watchdog = null;
  let loading = false;

  function notify(message, type) {
    if (typeof window.toast === 'function') window.toast(message, type || 'info', 3000);
    else console.warn('[GeoGebra]', message);
  }

  function setStatus(text, mode) {
    const el = $('gg-status');
    if (!el) return;
    el.textContent = text;
    el.dataset.mode = mode || '';
  }

  function setValue(text) {
    const el = $('gg-value');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }

  function showOverlay(text, mode) {
    const ov = $('gg-overlay');
    if (!ov) return;
    ov.hidden = !text;
    ov.dataset.mode = mode || '';
    ov.classList.toggle('error', mode === 'error');
    const label = $('gg-overlay-text');
    if (label) label.textContent = text || '';
    const retry = $('gg-retry');
    if (retry) retry.hidden = mode !== 'error';
  }

  function syncControls() {
    if (!$('gg-app')) return;
    $('gg-app').value = cfg.appName;
    $('gg-axes').checked = !!cfg.showAxes;
    $('gg-grid').checked = !!cfg.showGrid;
    $('gg-menu').checked = !!cfg.showMenuBar;
    $('gg-toolbar').checked = !!cfg.showToolBar;
    $('gg-algebra').checked = !!cfg.showAlgebraInput;
  }

  function readControls() {
    cfg = {
      appName: $('gg-app').value,
      showAxes: $('gg-axes').checked,
      showGrid: $('gg-grid').checked,
      showMenuBar: $('gg-menu').checked,
      showToolBar: $('gg-toolbar').checked,
      showAlgebraInput: $('gg-algebra').checked
    };
  }

  async function ensureConfig() {
    if (configLoaded) return;
    configLoaded = true;
    try {
      const c = await window.sv.getConfig();
      if (c && c.geogebra) cfg = Object.assign({}, DEFAULTS, c.geogebra);
    } catch (err) {
      console.warn('[GeoGebra] 读取配置失败，使用默认参数', err);
    }
    syncControls();
  }

  async function persist() {
    try {
      await window.sv.setConfig({ geogebra: cfg });
    } catch (err) {
      notify('保存显示参数失败：' + (err && err.message ? err.message : err), 'err');
    }
  }

  function ensureApi() {
    if (ready && api) return api;
    notify('图形引擎尚未就绪，请稍候或点击重试', 'err');
    return null;
  }

  function loadDeploy() {
    if (window.GGBApplet) return Promise.resolve();
    if (scriptPromise) return scriptPromise;
    scriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '../assets/geogebra/deployggb.js';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        scriptPromise = null;
        reject(new Error('本地 deployggb.js 加载失败'));
      };
      document.head.appendChild(s);
    });
    return scriptPromise;
  }

  function build() {
    const host = $('ggb-host');
    if (!host || !window.GGBApplet) return;
    if (watchdog) clearTimeout(watchdog);
    ready = false;
    api = null;
    host.innerHTML = '';
    showOverlay('正在加载 GeoGebra 引擎…', 'loading');
    setStatus('加载中…', 'loading');
    setValue('');

    const width = Math.max(320, host.clientWidth || 640);
    const height = Math.max(320, host.clientHeight || 520);
    const params = {
      appName: cfg.appName,
      width,
      height,
      language: 'zh-CN',
      showMenuBar: !!cfg.showMenuBar,
      showToolBar: !!cfg.showToolBar,
      showAlgebraInput: !!cfg.showAlgebraInput,
      showResetIcon: true,
      enableRightClick: true,
      enableShiftDragZoom: true,
      showGrid: !!cfg.showGrid,
      showAxes: !!cfg.showAxes,
      appletOnLoad: (instance) => {
        api = instance;
        ready = true;
        if (watchdog) clearTimeout(watchdog);
        showOverlay('');
        setStatus('已就绪', 'ok');
        try {
          instance.setSize(Math.max(320, host.clientWidth), Math.max(320, host.clientHeight));
        } catch { /* 某些应用类型不支持 */ }
      }
    };

    try {
      const applet = new window.GGBApplet(params, true);
      applet.inject('ggb-host');
    } catch (err) {
      showOverlay('引擎启动失败：' + (err && err.message ? err.message : err), 'error');
      setStatus('启动失败', 'err');
      return;
    }

    watchdog = setTimeout(() => {
      if (ready) return;
      showOverlay('加载超时，请检查网络后重试（GeoGebra 引擎需联网加载）', 'error');
      setStatus('加载超时', 'err');
    }, 40000);
  }

  function bind() {
    if (bound) return;
    bound = true;

    $('gg-apply').addEventListener('click', () => {
      readControls();
      persist();
      build();
    });

    $('gg-defaults').addEventListener('click', () => {
      cfg = Object.assign({}, DEFAULTS);
      syncControls();
      persist();
      build();
    });

    $('gg-retry').addEventListener('click', () => {
      load().catch((err) => notify(err.message, 'err'));
    });

    $('gg-run').addEventListener('click', () => {
      const a = ensureApi();
      if (!a) return;
      const cmd = $('gg-cmd').value.trim();
      if (!cmd) return notify('请输入要执行的命令', 'err');
      try {
        const ok = a.evalCommand(cmd);
        if (ok) {
          setValue('命令已执行：' + cmd + '（可用对象名读取结果）');
          notify('已执行命令', 'ok', 1800);
        } else {
          notify('命令无法解析，请检查语法', 'err');
        }
      } catch (err) {
        notify('执行失败：' + (err && err.message ? err.message : err), 'err');
      }
    });

    $('gg-cmd').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('gg-run').click();
      }
    });

    $('gg-read').addEventListener('click', () => {
      const a = ensureApi();
      if (!a) return;
      const name = $('gg-obj').value.trim();
      if (!name) return notify('请输入对象名，例如 f、A', 'err');
      try {
        const v = a.getValueString(name);
        if (v === null || v === undefined || v === '') notify('未找到对象：' + name, 'err');
        else setValue(name + ' = ' + v);
      } catch (err) {
        notify('读取失败：' + (err && err.message ? err.message : err), 'err');
      }
    });

    $('gg-undo').addEventListener('click', () => {
      const a = ensureApi();
      if (a) { try { a.undo(); } catch { /* 忽略 */ } }
    });
    $('gg-redo').addEventListener('click', () => {
      const a = ensureApi();
      if (a) { try { a.redo(); } catch { /* 忽略 */ } }
    });
    $('gg-fit').addEventListener('click', () => {
      const a = ensureApi();
      if (!a) return;
      try { a.setCoordSystem(-10, 10, -10, 10); } catch { /* 忽略 */ }
    });
    $('gg-reset').addEventListener('click', () => {
      const a = ensureApi();
      if (!a) return;
      try {
        a.reset();
        setValue('');
        notify('画布已清空', 'ok', 1800);
      } catch (err) {
        notify('清空失败：' + (err && err.message ? err.message : err), 'err');
      }
    });

    $('gg-export').addEventListener('click', () => {
      const a = ensureApi();
      if (!a) return;
      try {
        const data = a.getPNGBase64(2, false, 96);
        if (!data) return notify('导出失败：画布为空', 'err');
        const link = document.createElement('a');
        link.href = 'data:image/png;base64,' + data;
        link.download = 'geogebra-' + Date.now() + '.png';
        document.body.appendChild(link);
        link.click();
        link.remove();
        notify('已导出 PNG', 'ok');
      } catch (err) {
        notify('导出失败：' + (err && err.message ? err.message : err), 'err');
      }
    });

    document.querySelectorAll('[data-ggcmd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('gg-cmd').value = btn.dataset.ggcmd;
        $('gg-run').click();
      });
    });

    if (window.ResizeObserver) {
      const host = $('ggb-host');
      let raf = null;
      new ResizeObserver(() => {
        if (!ready || !api) return;
        if (raf) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          try {
            api.setSize(Math.max(320, host.clientWidth), Math.max(320, host.clientHeight));
          } catch { /* 忽略 */ }
        });
      }).observe(host);
    }
  }

  async function load() {
    if (loading || (ready && api)) return;
    loading = true;
    try {
      bind();
      await ensureConfig();
      showOverlay('正在加载 GeoGebra 引擎…', 'loading');
      setStatus('加载中…', 'loading');
      await loadDeploy();
      build();
    } catch (err) {
      showOverlay('加载失败：' + (err && err.message ? err.message : err), 'error');
      setStatus('加载失败', 'err');
    } finally {
      loading = false;
    }
  }

  window.addEventListener('xmax:page', (e) => {
    if (e && e.detail && e.detail.page === 'geogebra') {
      load().catch((err) => console.error('[GeoGebra]', err));
    }
  });

  window.XMAX_MODULES = window.XMAX_MODULES || {};
  window.XMAX_MODULES.geogebra = {
    load,
    isReady: () => ready,
    evalCommand: (cmd) => (ready && api ? api.evalCommand(cmd) : false),
    getValue: (name) => (ready && api ? api.getValueString(name) : ''),
    getConfig: () => Object.assign({}, cfg),
    rebuild: () => build()
  };
})();
