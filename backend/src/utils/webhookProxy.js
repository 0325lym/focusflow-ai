'use strict';
/**
 * 只轉送 LINE Webhook 的 proxy：透過 Cloudflare Tunnel 對外時，外界只碰得到這一個路徑，
 * 網站、登入 API、示範帳號都不會被公開。簽章由後端照常檢查。
 */
const http = require('node:http');

function createWebhookProxy({ target, path }) {
  const t = new URL(target);
  return http.createServer((req, res) => {
    let pathname = '';
    try { pathname = new URL(req.url, 'http://local').pathname; } catch { /* 不合法的網址 */ }
    if (pathname !== path || req.url.includes('..') || !['GET', 'POST'].includes(req.method)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const up = http.request({
      hostname: t.hostname, port: t.port, path, method: req.method,
      headers: { ...req.headers, host: t.host },
    }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('後端沒有回應');
    });
    req.pipe(up);
  });
}

/** 從 cloudflared 的輸出找出臨時通道網址 */
function parseTunnelUrl(line) {
  const m = String(line || '').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  return m ? m[0] : null;
}

module.exports = { createWebhookProxy, parseTunnelUrl };
