'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const downloader = require('./downloader');

const PAGE_FILE = path.join(__dirname, '..', 'assets', 'lan', 'index.html');
const DEFAULT_PORT = 8765;

let server = null;
let pageCache = null;
let state = { port: 0, urls: [] };

function lanUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  Object.keys(nets).forEach((name) => {
    (nets[name] || []).forEach((net) => {
      if (net.family === 'IPv4' && !net.internal) urls.push(`http://${net.address}:${port}`);
    });
  });
  return urls;
}

function sendJson(res, code, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function servePage(res) {
  try {
    if (!pageCache) pageCache = fs.readFileSync(PAGE_FILE);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': pageCache.length,
      'Cache-Control': 'no-store'
    });
    res.end(pageCache);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`页面加载失败：${err.message}`);
  }
}

async function handleParse(query, res) {
  const target = query.get('url') || '';
  if (!target) return sendJson(res, 200, { code: 400, msg: '请先粘贴分享链接' });
  try {
    const data = await downloader.parseShare(target);
    return sendJson(res, 200, { code: 200, data });
  } catch (err) {
    return sendJson(res, 200, { code: 500, msg: err.message || '解析失败' });
  }
}

function handleMedia(query, req, res) {
  const url = query.get('url') || '';
  const kind = query.get('kind') || '';
  const filename = query.get('name') || '';
  const inline = query.get('inline') === '1';
  return downloader.proxyMedia({
    url,
    kind,
    inline,
    filename,
    range: req.headers.range,
    res
  });
}

function handleRequest(req, res) {
  let query;
  try {
    query = new URL(req.url, 'http://lan.local');
  } catch {
    res.writeHead(400);
    return res.end('bad request');
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { code: 405, msg: '仅支持 GET' });
  }

  if (query.pathname === '/' || query.pathname === '/index.html') return servePage(res);
  if (query.pathname === '/api/ping') {
    return sendJson(res, 200, { ok: true, name: 'XMAX' });
  }
  if (query.pathname === '/api/parse') {
    handleParse(query.searchParams, res);
    return undefined;
  }
  if (query.pathname === '/api/media') return handleMedia(query.searchParams, req, res);

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  return res.end('Not Found');
}

function start({ port = DEFAULT_PORT } = {}) {
  if (server) {
    return Promise.resolve({ running: true, port: state.port, urls: state.urls });
  }

  return new Promise((resolve, reject) => {
    const s = http.createServer((req, res) => {
      try {
        handleRequest(req, res);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`服务异常：${err.message}`);
        } else {
          res.destroy();
        }
      }
    });

    s.on('error', (err) => {
      server = null;
      if (err.code === 'EADDRINUSE') {
        reject(new Error(`端口 ${port} 已被占用，请换一个端口`));
      } else {
        reject(err);
      }
    });

    s.listen(port, '0.0.0.0', () => {
      server = s;
      state = { port, urls: lanUrls(port) };
      resolve({ running: true, port, urls: state.urls });
    });
  });
}

function stop() {
  return new Promise((resolve) => {
    if (!server) {
      state = { port: 0, urls: [] };
      return resolve({ running: false, port: 0, urls: [] });
    }
    const s = server;
    server = null;
    state = { port: 0, urls: [] };
    s.close(() => resolve({ running: false, port: 0, urls: [] }));
    setTimeout(() => {
      try { if (s.closeAllConnections) s.closeAllConnections(); } catch { /* ignore */ }
    }, 600);
    return undefined;
  });
}

function status() {
  return { running: !!server, port: state.port, urls: state.urls };
}

module.exports = { start, stop, status, DEFAULT_PORT };
