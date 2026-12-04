'use strict';
/**
 * 迷你 Express（瀏覽器版）：實作後端用到的 Router / app.use / 路由參數 / router.param /
 * mergeParams / 錯誤處理中介層 / express.json / express.urlencoded / express.static，
 * 以及把 fetch 的 Request 轉成 req/res 再轉回 Response 的 dispatch()。
 */
const { Buffer } = require('./buffer');
const fs = require('./fs');
const path = require('./path');

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

function escapeRe(s) { return s.replace(/[.+*?^${}()|[\]\\]/g, '\\$&'); }

/** 路徑樣式 → 正規式；prefix=true 為 use() 的前綴比對 */
function compile(p, prefix) {
  if (p instanceof RegExp) return { regex: p, keys: [] };
  const keys = [];
  const segs = String(p || '/').replace(/\/+$/, '').split('/').slice(1);
  const src = segs.map((seg) => {
    if (seg.startsWith(':')) { keys.push(seg.slice(1)); return '/([^/]+?)'; }
    return `/${escapeRe(seg)}`;
  }).join('');
  const regex = prefix ? new RegExp(`^${src}(?=/|$)`, 'i') : new RegExp(`^${src}/?$`, 'i');
  return { regex, keys };
}

function flatten(list) {
  const out = [];
  for (const x of list) if (Array.isArray(x)) out.push(...flatten(x)); else if (x) out.push(x);
  return out;
}

function Router(opts = {}) {
  const router = (req, res, next) => router.handle(req, res, next);
  router.stack = [];
  router.params = {};
  router.mergeParams = !!opts.mergeParams;

  router.use = (...args) => {
    let paths = ['/'];
    if (typeof args[0] === 'string' || args[0] instanceof RegExp || (Array.isArray(args[0]) && typeof args[0][0] === 'string')) {
      paths = [].concat(args.shift());
    }
    const fns = flatten(args);
    for (const p of paths) {
      const { regex, keys } = compile(p, true);
      for (const fn of fns) router.stack.push({ method: null, regex, keys, fn, prefix: true });
    }
    return router;
  };

  for (const m of METHODS) {
    router[m] = (p, ...handlers) => {
      const { regex, keys } = compile(p, false);
      for (const fn of flatten(handlers)) router.stack.push({ method: m.toUpperCase(), regex, keys, fn, prefix: false });
      return router;
    };
  }
  router.all = (p, ...handlers) => {
    const { regex, keys } = compile(p, false);
    for (const fn of flatten(handlers)) router.stack.push({ method: null, regex, keys, fn, prefix: false });
    return router;
  };

  router.param = (name, fn) => { router.params[name] = fn; return router; };

  router.handle = (req, res, done) => {
    let idx = 0;
    const origUrl = req.url;
    const origBase = req.baseUrl || '';
    const origParams = req.params || {};

    const next = (err) => {
      req.url = origUrl;
      req.baseUrl = origBase;
      req.params = origParams;
      if (res.headersSent && !err) return undefined;
      while (idx < router.stack.length) {
        const layer = router.stack[idx];
        idx += 1;
        const pathname = req.url.split('?')[0] || '/';
        const m = layer.regex.exec(pathname);
        if (!m) continue;
        if (layer.method && layer.method !== req.method && !(layer.method === 'GET' && req.method === 'HEAD')) continue;
        const isErrorHandler = layer.fn.length === 4;
        if (err ? !isErrorHandler : isErrorHandler) continue;

        const params = {};
        layer.keys.forEach((k, i) => { try { params[k] = decodeURIComponent(m[i + 1]); } catch { params[k] = m[i + 1]; } });
        req.params = router.mergeParams ? { ...origParams, ...params } : (layer.prefix && !layer.keys.length ? origParams : params);
        if (layer.prefix) {
          const matched = m[0];
          req.baseUrl = origBase + matched;
          const rest = req.url.slice(matched.length);
          req.url = rest.startsWith('/') ? rest : `/${rest}`;
        }
        return runLayer(layer, err, params);
      }
      return done(err);
    };

    const runLayer = (layer, err, params) => {
      // router.param 回呼：同一請求同一值只執行一次
      const pending = layer.keys.filter((k) => router.params[k] && !(req._paramDone || {})[`${k}=${params[k]}`]);
      const call = () => {
        try {
          if (err) layer.fn(err, req, res, next);
          else layer.fn(req, res, next);
        } catch (e) { next(e); }
      };
      if (!pending.length) return call();
      const k = pending[0];
      req._paramDone = { ...(req._paramDone || {}), [`${k}=${params[k]}`]: true };
      try {
        return router.params[k](req, res, (e) => (e ? next(e) : runLayer(layer, err, params)), params[k], k);
      } catch (e) { return next(e); }
    };

    next();
  };

  return router;
}

// ---------------- 中介層 ----------------
function json({ verify } = {}) {
  return (req, res, next) => {
    if (req._body) return next();
    req.body = req.body || {};
    const ct = String(req.headers['content-type'] || '');
    if (!/json/i.test(ct)) return next();
    const raw = req._raw || Buffer.alloc(0);
    req._body = true;
    try { if (verify) verify(req, res, raw); } catch (e) { return next(e); }
    if (!raw.length) return next();
    try {
      req.body = JSON.parse(raw.toString('utf8'));
    } catch {
      const e = new Error('invalid json');
      e.type = 'entity.parse.failed';
      e.status = 400;
      return next(e);
    }
    return next();
  };
}

function urlencoded() {
  return (req, _res, next) => {
    if (req._body) return next();
    req.body = req.body || {};
    const ct = String(req.headers['content-type'] || '');
    if (!/application\/x-www-form-urlencoded/i.test(ct) || !req._raw) return next();
    req._body = true;
    req.body = Object.fromEntries(new URLSearchParams(req._raw.toString('utf8')));
    return next();
  };
}

const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.srt': 'text/plain; charset=utf-8', '.vtt': 'text/vtt; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.json': 'application/json', '.html': 'text/html; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
};

function serveStatic(root, opts = {}) {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let rel;
    try { rel = decodeURIComponent(req.path); } catch { rel = req.path; }
    const p = path.join(root, rel);
    const ok = p.startsWith(`${root}/`) && fs.existsSync(p) && fs.statSync(p).isFile();
    if (!ok) {
      if (opts.fallthrough === false) { const e = new Error('Not Found'); e.status = 404; return next(e); }
      return next();
    }
    return res.sendFile(p);
  };
}

// ---------------- req / res ----------------
function parseQuery(sp) {
  const q = {};
  for (const [k, v] of sp.entries()) {
    if (k in q) q[k] = [].concat(q[k], v); else q[k] = v;
  }
  return q;
}

function createRes(req, finish) {
  const headers = new Map();
  const res = {
    statusCode: 200,
    headersSent: false,
    locals: {},
    status(code) { res.statusCode = code; return res; },
    sendStatus(code) { res.statusCode = code; return res.send(String(code)); },
    setHeader(k, v) { headers.set(String(k).toLowerCase(), String(v)); return res; },
    getHeader(k) { return headers.get(String(k).toLowerCase()); },
    removeHeader(k) { headers.delete(String(k).toLowerCase()); },
    set(k, v) {
      if (typeof k === 'object') { for (const [a, b] of Object.entries(k)) res.setHeader(a, b); } else res.setHeader(k, v);
      return res;
    },
    header(k, v) { return res.set(k, v); },
    get(k) { return res.getHeader(k); },
    type(t) {
      const map = { json: 'application/json', html: 'text/html; charset=utf-8', text: 'text/plain; charset=utf-8' };
      res.setHeader('content-type', map[t] || (t.includes('/') ? t : (MIME[`.${t}`] || t)));
      return res;
    },
    json(obj) {
      if (!headers.has('content-type')) res.setHeader('content-type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify(obj));
    },
    send(body) {
      if (body === undefined || body === null) return res.end();
      if (typeof body === 'string') {
        if (!headers.has('content-type')) res.setHeader('content-type', 'text/html; charset=utf-8');
        return res.end(body);
      }
      if (body instanceof Uint8Array || body instanceof ArrayBuffer || body instanceof Blob) {
        if (!headers.has('content-type')) res.setHeader('content-type', 'application/octet-stream');
        return res.end(body);
      }
      return res.json(body);
    },
    sendFile(p, _opts, cb) {
      const file = fs.__vfs.files.get(path.resolve(p));
      if (!file) {
        const e = new Error('Not Found'); e.status = 404;
        if (typeof cb === 'function') return cb(e);
        if (typeof _opts === 'function') return _opts(e);
        return res.status(404).end('Not Found');
      }
      const data = file.data;
      if (!headers.has('content-type')) res.setHeader('content-type', MIME[path.extname(p).toLowerCase()] || 'application/octet-stream');
      res.setHeader('accept-ranges', 'bytes');
      const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
      if (range && data.length) {
        let start = range[1] === '' ? null : Number(range[1]);
        let end = range[2] === '' ? null : Number(range[2]);
        if (start === null) { start = Math.max(0, data.length - (end || 0)); end = data.length - 1; }
        if (end === null || end >= data.length) end = data.length - 1;
        if (start > end || start >= data.length) {
          res.setHeader('content-range', `bytes */${data.length}`);
          return res.status(416).end();
        }
        res.setHeader('content-range', `bytes ${start}-${end}/${data.length}`);
        return res.status(206).end(data.subarray(start, end + 1));
      }
      return res.end(data);
    },
    redirect(a, b) {
      const [code, url] = typeof a === 'number' ? [a, b] : [302, a];
      res.statusCode = code;
      res.setHeader('location', url);
      return res.end();
    },
    on() { return res; },
    once() { return res; },
    end(data) {
      if (res.headersSent) return res;
      res.headersSent = true;
      finish({ status: res.statusCode, headers, body: data });
      return res;
    },
  };
  return res;
}

/** 把 fetch Request 交給 app 處理，回傳 Response；basePath 為網站子路徑（例如 /focusflow-ai/） */
async function dispatch(app, request, { basePath = '/', timeoutMs = 180000 } = {}) {
  const url = new URL(request.url);
  let pathname = url.pathname;
  if (basePath !== '/' && pathname.startsWith(basePath)) pathname = pathname.slice(basePath.length - 1);
  const headers = {};
  request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  const req = {
    method: request.method.toUpperCase(),
    url: pathname + url.search,
    originalUrl: pathname + url.search,
    baseUrl: '',
    params: {},
    query: parseQuery(url.searchParams),
    headers,
    ip: '127.0.0.1',
    ips: [],
    protocol: url.protocol.replace(':', ''),
    secure: url.protocol === 'https:',
    hostname: url.hostname,
    get(name) { return headers[String(name).toLowerCase()]; },
    header(name) { return headers[String(name).toLowerCase()]; },
    on() { return req; },
  };
  Object.defineProperty(req, 'path', { get() { return req.url.split('?')[0]; } });
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const ct = String(headers['content-type'] || '');
    if (/multipart\/form-data/i.test(ct)) req._formData = await request.formData();
    else req._raw = Buffer.from(new Uint8Array(await request.arrayBuffer()));
  }

  const out = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ status: 504, headers: new Map([['content-type', 'application/json']]), body: JSON.stringify({ success: false, error: { code: 'TIMEOUT', message: '處理逾時' } }) }), timeoutMs);
    const finish = (r) => { clearTimeout(timer); resolve(r); };
    const res = createRes(req, finish);
    app.handle(req, res, (err) => {
      if (res.headersSent) return;
      if (err) {
        console.error('[demo] 未處理的錯誤', err);
        res.status(err.status || 500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: '系統發生錯誤，請稍後再試' } });
      } else {
        res.status(404).json({ success: false, error: { code: 'ROUTE_NOT_FOUND', message: `找不到：${req.method} ${req.path}` } });
      }
    });
  });

  const h = new Headers();
  for (const [k, v] of out.headers) h.set(k, v);
  const noBody = req.method === 'HEAD' || out.status === 204 || out.status === 304;
  let body = noBody || out.body === undefined ? null : out.body;
  if (body instanceof Uint8Array) body = new Uint8Array(body); // 複製成一般 Uint8Array，避免與虛擬檔案共用記憶體
  return new Response(body, { status: out.status, headers: h });
}

function express() {
  const app = Router();
  const settings = {};
  app.disable = (k) => { settings[k] = false; return app; };
  app.enable = (k) => { settings[k] = true; return app; };
  app.set = (k, v) => { settings[k] = v; return app; };
  app.listen = () => { throw new Error('瀏覽器展示版不支援 listen()'); };
  return app;
}

express.Router = Router;
express.json = json;
express.urlencoded = urlencoded;
express.static = serveStatic;
express.dispatch = dispatch;

module.exports = express;
