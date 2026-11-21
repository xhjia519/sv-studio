'use strict';

const http = require('http');
const https = require('https');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';

// 复用 TCP/TLS 连接：分片下载时避免每个分片重新握手，
// 在 HTTPS CDN（抖音/B站）上能省掉大量 RTT，是"加线程不提速"的主要网络侧原因之一。
const httpAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 20000, maxSockets: 64, maxFreeSockets: 16 });
const httpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 20000, maxSockets: 64, maxFreeSockets: 16 });

function agentFor(u) {
  return u.protocol === 'https:' ? httpsAgent : httpAgent;
}

function openStream(urlStr, headers, signal, redirectsLeft = 6) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(Object.assign(new Error('已取消'), { code: 'CANCELLED' }));
      return;
    }
    let u;
    try {
      u = new URL(urlStr);
    } catch {
      reject(new Error(`链接格式不正确：${urlStr}`));
      return;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      reject(new Error(`不支持的协议：${u.protocol}`));
      return;
    }

    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, {
      method: 'GET',
      agent: agentFor(u),
      headers: Object.assign({
        'User-Agent': UA,
        'Accept': '*/*',
        'Accept-Encoding': 'identity',
        'Connection': 'keep-alive'
      }, headers)
    }, (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirectsLeft > 0) {
        res.resume();
        openStream(new URL(res.headers.location, u).href, headers, signal, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      resolve({ res, req });
    });

    if (signal) {
      signal.reqs = signal.reqs || new Set();
      signal.reqs.add(req);
      req.on('close', () => { if (signal.reqs) signal.reqs.delete(req); });
    }

    req.setTimeout(30000, () => req.destroy(new Error('连接超时')));
    req.on('error', (err) => {
      if (signal && signal.aborted) reject(Object.assign(new Error('已取消'), { code: 'CANCELLED' }));
      else reject(err);
    });
    req.end();
  });
}

function destroyAgents() {
  try { httpAgent.destroy(); } catch { /* ignore */ }
  try { httpsAgent.destroy(); } catch { /* ignore */ }
}

module.exports = { UA, agentFor, openStream, destroyAgents };
