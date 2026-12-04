'use strict';
/** jsonwebtoken 瀏覽器版：HS256 sign / verify（含 exp 檢查與相同的錯誤名稱） */
const { Buffer } = require('./buffer');
const crypto = require('./crypto');

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

function parseExpires(v) {
  if (typeof v === 'number') return v;
  const m = /^(\d+)\s*([smhd]?)$/.exec(String(v || '').trim());
  if (!m) return null;
  return Number(m[1]) * ({ '': 1, s: 1, m: 60, h: 3600, d: 86400 })[m[2]];
}

function sign(payload, secret, opts = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: now };
  const ttl = parseExpires(opts.expiresIn);
  if (ttl) body.exp = now + ttl;
  const head = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(body)}`;
  return `${head}.${crypto.createHmac('sha256', secret).update(head).digest('base64url')}`;
}

function fail(name, message) {
  const e = new Error(message);
  e.name = name;
  return e;
}

function verify(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw fail('JsonWebTokenError', 'jwt malformed');
  const expected = crypto.createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest('base64url');
  if (expected !== parts[2]) throw fail('JsonWebTokenError', 'invalid signature');
  let payload;
  try { payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { throw fail('JsonWebTokenError', 'jwt malformed'); }
  if (payload.exp && Math.floor(Date.now() / 1000) >= payload.exp) throw fail('TokenExpiredError', 'jwt expired');
  return payload;
}

module.exports = { sign, verify, decode: (t) => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString('utf8')); } catch { return null; } } };
