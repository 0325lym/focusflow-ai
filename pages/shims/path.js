'use strict';
/** POSIX path（瀏覽器版，虛擬檔案系統的工作目錄為 /app） */
const CWD = '/app';

function normalizeParts(parts, absolute) {
  const out = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!absolute) out.push('..'); continue; }
    out.push(p);
  }
  return out;
}

function normalize(p) {
  const s = String(p);
  const absolute = s.startsWith('/');
  const trailing = s.endsWith('/') && s.length > 1;
  const res = normalizeParts(s.split('/'), absolute).join('/');
  const r = (absolute ? '/' : '') + res + (trailing && res ? '/' : '');
  return r || (absolute ? '/' : '.');
}

function join(...parts) {
  const filtered = parts.filter((x) => x !== undefined && x !== null && String(x) !== '').map(String);
  if (!filtered.length) return '.';
  return normalize(filtered.join('/'));
}

function resolve(...parts) {
  let resolved = '';
  for (let i = parts.length - 1; i >= 0 && !resolved.startsWith('/'); i -= 1) {
    const p = String(parts[i] ?? '');
    if (!p) continue;
    resolved = resolved ? `${p}/${resolved}` : p;
  }
  if (!resolved.startsWith('/')) resolved = `${CWD}/${resolved}`;
  const n = normalize(resolved);
  return n.length > 1 && n.endsWith('/') ? n.slice(0, -1) : n;
}

function dirname(p) {
  const s = String(p).replace(/\/+$/, '');
  const i = s.lastIndexOf('/');
  if (i < 0) return '.';
  if (i === 0) return '/';
  return s.slice(0, i);
}

function basename(p, ext) {
  let b = String(p).replace(/\/+$/, '');
  b = b.slice(b.lastIndexOf('/') + 1);
  if (ext && b.endsWith(ext) && b !== ext) b = b.slice(0, -ext.length);
  return b;
}

function extname(p) {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i <= 0 ? '' : b.slice(i);
}

function isAbsolute(p) { return String(p).startsWith('/'); }

function relative(from, to) {
  const a = resolve(from).split('/').filter(Boolean);
  const b = resolve(to).split('/').filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

const path = { sep: '/', delimiter: ':', normalize, join, resolve, dirname, basename, extname, isAbsolute, relative };
path.posix = path;
module.exports = path;
