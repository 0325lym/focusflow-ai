'use strict';
/**
 * 把本機完整版經由通道公開時的「大門」：
 *   - 沒有存取碼的人只看得到輸入存取碼的畫面，網站、API、影片都碰不到
 *   - 通過的請求一律標上 X-FocusFlow-Public，後端據此關閉管理員、開發工具與內部 API
 *     （見 middleware/publicMode.middleware.js）；訪客自己帶的同名標頭會被覆寫
 *   - 存取碼有兩種：code 給信任的人（可以用示範帳號），visitorCode 給投影的 QR code（只能免註冊體驗或用自己的帳號）
 */
const http = require('node:http');
const crypto = require('node:crypto');

const COOKIE = 'ff_share';
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // 去掉容易看錯的 0 1 i l o

function newShareCode() {
  const pick = () => Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
  return [pick(), pick(), pick()].join('-');
}

function same(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

const gatePage = (message) => `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>FocusFlow AI</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f6fb;font-family:system-ui,"Microsoft JhengHei",sans-serif;color:#1c2033}
form{background:#fff;padding:32px;border-radius:16px;box-shadow:0 8px 30px rgba(30,30,80,.1);width:min(340px,86vw)}
h1{font-size:20px;margin:0 0 8px}p{margin:0 0 16px;color:#5b6178;font-size:14px}.err{color:#c0263b}
input{width:100%;box-sizing:border-box;padding:12px;font-size:18px;border:1px solid #cfd3e3;border-radius:10px;letter-spacing:1px}
button{margin-top:12px;width:100%;padding:12px;font-size:16px;border:0;border-radius:10px;background:#4f46e5;color:#fff;cursor:pointer}
</style></head><body><form method="post" action="/__share"><h1>FocusFlow AI 展示</h1>
<p${message ? ' class="err"' : ''}>${message || '請輸入展示者提供的存取碼。'}</p>
<input name="code" aria-label="存取碼" autocomplete="off" autocapitalize="none" autofocus required><button>進入</button></form></body></html>`;

function createShareProxy({ target, code, visitorCode }) {
  const t = new URL(target);
  // 重新啟動後舊的 cookie 全部失效
  const passes = [{ code, mode: '1' }, ...(visitorCode ? [{ code: visitorCode, mode: 'visitor' }] : [])]
    .map((p) => ({ ...p, session: crypto.randomBytes(32).toString('hex') }));
  const passOfCode = (v) => passes.find((p) => same(String(v || '').trim().toLowerCase(), p.code.toLowerCase()));
  const passOfCookie = (req) => passes.find((p) => same(readCookie(req, COOKIE), p.session));

  const deny = (req, res, message) => {
    const html = String(req.headers.accept || '').includes('text/html') || req.url.startsWith('/__share');
    res.writeHead(401, { 'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
    res.end(html ? gatePage(message) : JSON.stringify({ success: false, error: { code: 'SHARE_CODE_REQUIRED', message: '請先輸入存取碼' } }));
  };
  const admit = (res, location, { session }) => {
    res.writeHead(302, {
      Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Set-Cookie': `${COOKIE}=${session}; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax`,
    });
    res.end();
  };

  const server = http.createServer((req, res) => {
    let url;
    try { url = new URL(req.url, 'http://gate.local'); } catch { res.writeHead(400); res.end(); return; }

    if (url.pathname === '/__share') {
      if (req.method !== 'POST') { admitOrAsk(req, res); return; }
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 1000) req.destroy(); });
      req.on('end', () => {
        const pass = passOfCode(new URLSearchParams(body).get('code'));
        if (pass) admit(res, '/', pass); else deny(req, res, '存取碼不正確，請再試一次。');
      });
      return;
    }
    if (req.method === 'GET' && url.searchParams.has('code') && !url.pathname.startsWith('/api/')) {
      const pass = passOfCode(url.searchParams.get('code'));
      if (pass) {
        url.searchParams.delete('code');
        // 只留站內路徑：開頭多餘的斜線會被瀏覽器當成外部網址
        const path = `/${url.pathname.replace(/^(?:[/\\]|%5c|%2f)+/i, '')}`;
        admit(res, `${path}${url.searchParams.size ? `?${url.searchParams}` : ''}`, pass);
        return;
      }
    }
    const pass = passOfCookie(req);
    if (!pass) { deny(req, res, url.searchParams.has('code') ? '存取碼不正確，請再試一次。' : ''); return; }
    forward(req, res, pass);
  });

  function admitOrAsk(req, res) {
    if (passOfCookie(req)) { res.writeHead(302, { Location: '/' }); res.end(); } else deny(req, res, '');
  }

  function forward(req, res, { mode }) {
    const headers = { ...req.headers, host: t.host, 'x-focusflow-public': mode };
    delete headers.cookie; // 後端不使用 cookie，存取憑證不往後送
    const up = http.request({ hostname: t.hostname, port: t.port, path: req.url, method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode, { ...r.headers, 'x-robots-tag': 'noindex' });
      r.pipe(res);
    });
    up.on('error', () => {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('展示者的電腦目前沒有回應，請稍後再試。');
    });
    res.on('close', () => up.destroy());
    req.pipe(up);
  }

  server.requestTimeout = 0; // 上傳影片可能超過預設的 5 分鐘
  return server;
}

module.exports = { createShareProxy, newShareCode };
