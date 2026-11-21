'use strict';

const net = require('net');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PHP = 'D:\\server\\php83\\php.exe';
const PHP_ROOT = 'D:\\projects\\short_videos';
const CA = 'D:\\server\\cacert.pem';
const NGINX = 'D:\\server\\nginx\\nginx.exe';
const NGINX_HOME = 'D:\\server\\nginx';
const LOG_DIR = 'D:\\server\\logs';
const WATCHDOG = 'D:\\server\\watchdog.ps1';
const WORKER_PORTS = [9001, 9002, 9003, 9004, 9005, 9006];

let watchdogCache = { at: 0, value: false };

function checkPort(port, host = '127.0.0.1', timeout = 600) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

function checkApi(timeout = 4000) {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:8080/api/sv.php', { timeout }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          resolve(json && typeof json.code === 'number');
        } catch {
          resolve(res.statusCode === 200);
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

function isWatchdogRunning() {
  if (Date.now() - watchdogCache.at < 5000) return Promise.resolve(watchdogCache.value);
  return new Promise((resolve) => {
    const cmd = '(Get-CimInstance Win32_Process -Filter "Name = \'powershell.exe\'" | Where-Object { $_.CommandLine -like \'*watchdog.ps1*\' }).Count';
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], {
      windowsHide: true
    });
    let out = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      watchdogCache = { at: Date.now(), value };
      resolve(value);
    };
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => finish(Number(String(out).trim()) > 0));
    child.on('error', () => finish(false));
    setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish(false);
    }, 8000);
  });
}

async function status() {
  const [api, nginx] = await Promise.all([checkApi(), checkPort(8080)]);
  const workers = await Promise.all(WORKER_PORTS.map(async (port) => ({
    port,
    up: await checkPort(port)
  })));
  const watchdog = await isWatchdogRunning();
  return {
    api,
    nginx,
    workers,
    watchdog,
    at: Date.now()
  };
}

function startWorkers() {
  const logFile = path.join(LOG_DIR, 'php-studio.log');
  let fd = null;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fd = fs.openSync(logFile, 'a');
  } catch { /* 日志打不开就丢弃输出 */ }

  const started = [];
  WORKER_PORTS.forEach((port) => {
    checkPort(port, '127.0.0.1', 300).then((up) => {
      if (up) return;
      const args = [
        '-d', `curl.cainfo=${CA}`,
        '-d', `openssl.cafile=${CA}`,
        '-d', 'display_errors=0',
        '-d', 'log_errors=1',
        '-d', `error_log=${path.join(LOG_DIR, `php${port}.err.log`)}`,
        '-S', `127.0.0.1:${port}`,
        '-t', PHP_ROOT
      ];
      const child = spawn(PHP, args, {
        cwd: PHP_ROOT,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', fd || 'ignore', fd || 'ignore']
      });
      child.unref();
      started.push(port);
      child.on('error', () => { /* 未安装 PHP 时静默忽略 */ });
    });
  });
  return started;
}

function startNginx() {
  const child = spawn(NGINX, ['-p', `${NGINX_HOME}/`, '-c', 'conf/shortvideos.conf'], {
    cwd: NGINX_HOME,
    detached: true,
    windowsHide: true,
    stdio: 'ignore'
  });
  child.unref();
  child.on('error', () => { /* 未安装 nginx 时静默忽略 */ });
}

function killImage(image) {
  try {
    spawn('taskkill', ['/IM', image, '/F'], { windowsHide: true, stdio: 'ignore' })
      .on('error', () => { /* ignore */ });
  } catch { /* ignore */ }
}

function startWatchdog() {
  const child = spawn('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', WATCHDOG
  ], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore'
  });
  child.unref();
  child.on('error', () => { /* ignore */ });
  watchdogCache = { at: 0, value: false };
}

async function action(name) {
  if (name === 'start') {
    startWorkers();
    await new Promise((r) => setTimeout(r, 600));
    if (!(await checkPort(8080))) startNginx();
    return { ok: true, message: '已发送启动指令' };
  }
  if (name === 'stop') {
    killImage('nginx.exe');
    killImage('php.exe');
    return { ok: true, message: '已停止 nginx 与 PHP 池' };
  }
  if (name === 'watchdog') {
    startWatchdog();
    return { ok: true, message: '看护进程已拉起' };
  }
  throw new Error('未知操作');
}

const LOG_FILES = {
  watchdog: path.join(LOG_DIR, 'watchdog.log'),
  nginx: path.join(NGINX_HOME, 'logs', 'error.log'),
  access: path.join(NGINX_HOME, 'logs', 'access.log'),
  php: path.join(LOG_DIR, 'php-studio.log')
};

function tailLogs(name, lines = 160) {
  const file = LOG_FILES[name] || LOG_FILES.watchdog;
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const all = text.split(/\r?\n/).filter((l) => l !== '');
    return {
      file,
      lines: all.slice(-lines)
    };
  } catch (err) {
    return { file, lines: [`（无法读取日志：${err.message}）`] };
  }
}

module.exports = { status, action, tailLogs, WORKER_PORTS };
