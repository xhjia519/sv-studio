/* XMAX · 倒数日历（独立模块，数据保存在本机 localStorage） */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const STORE = 'xmax.countdown.events.v1';
  const LEAD_LABEL = { 10: '提前 10 分钟', 60: '提前 1 小时', 1440: '提前 1 天' };

  let events = read();
  let nodes = new Map();
  let bound = false;

  function notify(message, type) {
    if (typeof window.toast === 'function') window.toast(message, type || 'info', 3200);
    else console.warn('[倒数日历]', message);
  }

  function normalize(raw) {
    if (!raw || typeof raw.name !== 'string') return null;
    const time = Number(raw.time);
    if (!Number.isFinite(time)) return null;
    return {
      id: String(raw.id || 'cd-' + time + '-' + Math.random().toString(36).slice(2, 6)),
      name: raw.name.slice(0, 60),
      time,
      mode: raw.mode === 'up' ? 'up' : 'down',
      remind: Number(raw.remind) || 0,
      fired: !!raw.fired
    };
  }

  function read() {
    try {
      const raw = localStorage.getItem(STORE);
      const arr = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(arr)) return [];
      return arr.map(normalize).filter(Boolean);
    } catch (err) {
      console.warn('[倒数日历] 读取本地数据失败', err);
      return [];
    }
  }

  function save() {
    try {
      localStorage.setItem(STORE, JSON.stringify(events));
      return true;
    } catch (err) {
      notify('保存失败：' + (err && err.message ? err.message : err), 'err');
      return false;
    }
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function fmtDate(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function emptyState() {
    const box = document.createElement('div');
    box.className = 'cd-empty';
    const t = document.createElement('div');
    t.textContent = '还没有日期事件';
    const h = document.createElement('div');
    h.className = 'hint';
    h.textContent = '填写事件名称与时间，支持倒数（还有多久）与正数（已经过多久）两种计算方式';
    box.appendChild(t);
    box.appendChild(h);
    return box;
  }

  function makeCard(ev) {
    const card = document.createElement('article');
    card.className = 'cd-card' + (ev.mode === 'up' ? ' up' : '');
    card.dataset.id = ev.id;

    const head = document.createElement('div');
    head.className = 'cd-head';
    const name = document.createElement('span');
    name.className = 'cd-name';
    name.textContent = ev.name;
    name.title = ev.name;
    const del = document.createElement('button');
    del.className = 'mini cd-del';
    del.type = 'button';
    del.textContent = '删除';
    del.dataset.id = ev.id;
    head.appendChild(name);
    head.appendChild(del);

    const target = document.createElement('div');
    target.className = 'cd-target';
    target.textContent = (ev.mode === 'up' ? '起点 ' : '目标 ') + fmtDate(ev.time);

    const remain = document.createElement('div');
    remain.className = 'cd-remain';
    const parts = [
      ['days', '天'],
      ['hours', '时'],
      ['mins', '分']
    ];
    const refs = {};
    parts.forEach(([key, unit]) => {
      const num = document.createElement('span');
      num.className = 'cd-num';
      num.textContent = '0';
      const u = document.createElement('span');
      u.className = 'cd-unit';
      u.textContent = unit;
      remain.appendChild(num);
      remain.appendChild(u);
      refs[key] = num;
    });

    const foot = document.createElement('div');
    foot.className = 'cd-foot';
    const secs = document.createElement('span');
    secs.className = 'hint cd-secs';
    const badge = document.createElement('span');
    badge.className = 'badge soft';
    const lead = document.createElement('span');
    lead.className = 'hint';
    lead.textContent = ev.mode === 'up'
      ? '正数模式'
      : ev.remind ? (LEAD_LABEL[ev.remind] || '提前 ' + ev.remind + ' 分钟') + '提醒' : '不提醒';
    foot.appendChild(secs);
    const right = document.createElement('span');
    right.className = 'row gap8';
    right.appendChild(lead);
    right.appendChild(badge);
    foot.appendChild(right);

    card.appendChild(head);
    card.appendChild(target);
    card.appendChild(remain);
    card.appendChild(foot);

    nodes.set(ev.id, { days: refs.days, hours: refs.hours, mins: refs.mins, secs, badge, card });
    return card;
  }

  function updateStats() {
    const total = events.length;
    const upcoming = events
      .filter((e) => e.mode !== 'up' && e.time > Date.now())
      .sort((a, b) => a.time - b.time)[0];
    if ($('cd-count')) $('cd-count').textContent = String(total);
    if ($('cd-next')) {
      $('cd-next').textContent = upcoming
        ? upcoming.name + ' · ' + fmtDate(upcoming.time)
        : '暂无进行中的倒计时事件';
    }
  }

  function render() {
    const list = $('cd-list');
    if (!list) return;
    list.innerHTML = '';
    nodes = new Map();
    const sorted = events.slice().sort((a, b) => a.time - b.time);
    updateStats();
    if (!sorted.length) {
      list.appendChild(emptyState());
      return;
    }
    sorted.forEach((ev) => list.appendChild(makeCard(ev)));
    tick();
  }

  function tick() {
    if (!nodes.size) return;
    const now = Date.now();
    events.forEach((ev) => {
      const ref = nodes.get(ev.id);
      if (!ref) return;

      if (ev.mode === 'up') {
        const elapsed = now - ev.time;
        if (elapsed < 0) {
          ref.days.textContent = '0';
          ref.hours.textContent = '00';
          ref.mins.textContent = '00';
          ref.secs.textContent = '尚未到达起点';
          ref.badge.textContent = '未开始';
          ref.card.classList.remove('done');
          return;
        }
        const days = Math.floor(elapsed / 86400000);
        const hours = Math.floor((elapsed % 86400000) / 3600000);
        const mins = Math.floor((elapsed % 3600000) / 60000);
        const secs = Math.floor((elapsed % 60000) / 1000);
        ref.days.textContent = String(days);
        ref.hours.textContent = pad(hours);
        ref.mins.textContent = pad(mins);
        ref.secs.textContent = '已经过 ' + days + ' 天 ' + pad(hours) + ':' + pad(mins) + ':' + pad(secs);
        ref.badge.textContent = '正数中';
        ref.card.classList.remove('done');
        return;
      }

      const remain = ev.time - now;
      if (remain <= 0) {
        ref.days.textContent = '0';
        ref.hours.textContent = '00';
        ref.mins.textContent = '00';
        ref.secs.textContent = '目标时间已到';
        ref.badge.textContent = '已结束';
        ref.card.classList.add('done');
        return;
      }
      const days = Math.floor(remain / 86400000);
      const hours = Math.floor((remain % 86400000) / 3600000);
      const mins = Math.floor((remain % 3600000) / 60000);
      const secs = Math.floor((remain % 60000) / 1000);
      ref.days.textContent = String(days);
      ref.hours.textContent = pad(hours);
      ref.mins.textContent = pad(mins);
      ref.secs.textContent = '剩余 ' + days + ' 天 ' + pad(hours) + ':' + pad(mins) + ':' + pad(secs);
      ref.badge.textContent = days > 0 ? '进行中' : '即将开始';
      ref.card.classList.remove('done');
    });
  }

  function fire(ev) {
    const minutes = Math.max(1, Math.round((ev.time - Date.now()) / 60000));
    const body = '距离「' + ev.name + '」还有约 ' + minutes + ' 分钟';
    notify(body, 'ok');
    try {
      if (!('Notification' in window)) return;
      const show = () => {
        try {
          new Notification('倒数日历', { body });
        } catch (err) {
          console.warn('[倒数日历] 系统通知失败', err);
        }
      };
      if (Notification.permission === 'granted') show();
      else if (Notification.permission === 'default') {
        Notification.requestPermission().then((p) => { if (p === 'granted') show(); }).catch(() => {});
      }
    } catch (err) {
      console.warn('[倒数日历] 通知不可用', err);
    }
  }

  function checkReminders() {
    const now = Date.now();
    let changed = false;
    events.forEach((ev) => {
      if (ev.mode === 'up' || !ev.remind || ev.fired || ev.time <= now) return;
      if (ev.time - now <= ev.remind * 60000) {
        ev.fired = true;
        changed = true;
        fire(ev);
      }
    });
    if (changed) save();
  }

  function add(payload) {
    const name = String((payload && payload.name) || '').trim();
    if (!name) return { ok: false, msg: '请填写事件名称' };
    const time = Number(payload.time);
    if (!Number.isFinite(time) || time <= 0) return { ok: false, msg: '请选择有效的目标时间' };
    const mode = payload.mode === 'up' ? 'up' : 'down';
    if (mode === 'up' && time > Date.now()) return { ok: false, msg: '正数模式请选择当前或过去的时间' };
    const ev = {
      id: 'cd-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: name.slice(0, 60),
      time,
      mode,
      remind: mode === 'up' ? 0 : Number(payload.remind) || 0,
      fired: false
    };
    events.push(ev);
    save();
    render();
    checkReminders();
    return { ok: true, event: ev };
  }

  function remove(id) {
    const before = events.length;
    events = events.filter((e) => e.id !== id);
    if (events.length === before) return false;
    save();
    render();
    return true;
  }

  function clearEnded() {
    const before = events.length;
    const now = Date.now();
    events = events.filter((e) => e.mode === 'up' || e.time > now);
    const removed = before - events.length;
    if (removed) {
      save();
      render();
    }
    return removed;
  }

  function addFromForm() {
    const name = $('cd-name').value.trim();
    const dateVal = $('cd-date').value;
    const mode = $('cd-mode').value === 'up' ? 'up' : 'down';
    const remind = mode === 'up' ? 0 : Number($('cd-remind').value) || 0;
    if (!name) return notify('请填写事件名称', 'err');
    if (!dateVal) return notify(mode === 'up' ? '请选择起点日期与时间' : '请选择目标日期与时间', 'err');
    const time = new Date(dateVal).getTime();
    if (!Number.isFinite(time)) return notify('日期格式无效', 'err');
    if (mode === 'up' && time > Date.now()) return notify('正数模式请选择当前或过去的时间', 'err');
    if (mode === 'down' && time <= Date.now()) return notify('倒数模式的目标时间需要晚于当前时间', 'err');

    const res = add({ name, time, remind, mode });
    if (!res.ok) return notify(res.msg, 'err');

    $('cd-name').value = '';
    $('cd-date').value = '';
    $('cd-remind').value = '0';
    notify(mode === 'up' ? '已添加正数事件' : '已添加倒计时事件', 'ok', 2000);

    if (remind > 0 && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }

  function toInputValue(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function syncMode() {
    const date = $('cd-date');
    const remind = $('cd-remind');
    if (!date || !remind) return;
    const up = $('cd-mode').value === 'up';
    remind.disabled = up;
    if (up) {
      remind.value = '0';
      date.removeAttribute('min');
      date.max = toInputValue(Date.now());
    } else {
      date.removeAttribute('max');
      date.min = toInputValue(Date.now() + 60000);
    }
  }

  function bind() {
    if (bound) return;
    bound = true;

    $('cd-add').addEventListener('click', addFromForm);
    $('cd-mode').addEventListener('change', syncMode);
    $('cd-name').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addFromForm();
      }
    });
    $('cd-clear-ended').addEventListener('click', () => {
      const removed = clearEnded();
      notify(removed ? '已清理 ' + removed + ' 个已结束事件' : '没有已结束的倒数事件', removed ? 'ok' : 'info');
    });
    $('cd-list').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-id]');
      if (!btn) return;
      if (remove(btn.dataset.id)) notify('已删除事件', 'ok', 1600);
    });

    syncMode();

    setInterval(tick, 1000);
    setInterval(checkReminders, 30000);
  }

  function activate() {
    render();
    checkReminders();
  }

  window.addEventListener('xmax:page', (e) => {
    if (e && e.detail && e.detail.page === 'countdown') activate();
  });

  window.XMAX_MODULES = window.XMAX_MODULES || {};
  window.XMAX_MODULES.countdown = {
    activate,
    add,
    remove,
    clearEnded,
    list: () => events.map((e) => Object.assign({}, e)),
    render
  };

  // 页面加载即绑定，保证即使用户未打开页面也能按时触发提醒
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
