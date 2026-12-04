'use strict';
/**
 * node:fs 瀏覽器版：記憶體中的虛擬檔案系統。
 * 檔案內容在 Service Worker 啟動時由 IndexedDB 載入，異動記錄在 vfs.dirty / vfs.deleted，
 * 由 Service Worker 在每個請求結束後寫回 IndexedDB。
 */
const path = require('./path');
const { Buffer } = require('./buffer');
const EventEmitter = require('./events');

const vfs = {
  files: new Map(), // 絕對路徑 -> { data: Buffer, mtimeMs }
  dirs: new Set(['/']),
  dirty: new Set(),
  deleted: new Set(),
  onChange: null,
};

const abs = (p) => path.resolve(String(p));
const changed = (p, del = false) => {
  if (del) { vfs.dirty.delete(p); vfs.deleted.add(p); } else { vfs.deleted.delete(p); vfs.dirty.add(p); }
  if (vfs.onChange) vfs.onChange();
};

function enoent(p, op) {
  const e = new Error(`ENOENT: no such file or directory, ${op} '${p}'`);
  e.code = 'ENOENT';
  return e;
}

function ensureParent(p) {
  let d = path.dirname(p);
  const chain = [];
  while (d && !vfs.dirs.has(d)) { chain.push(d); d = path.dirname(d); }
  for (const x of chain) vfs.dirs.add(x);
}

function toData(data, encoding) {
  if (typeof data === 'string') return Buffer.from(data, typeof encoding === 'string' ? encoding : encoding?.encoding || 'utf8');
  return Buffer.from(data);
}

function existsSync(p) {
  const a = abs(p);
  return vfs.files.has(a) || vfs.dirs.has(a);
}

function mkdirSync(p) {
  const a = abs(p);
  ensureParent(`${a}/x`);
  vfs.dirs.add(a);
}

function writeFileSync(p, data, encoding) {
  const a = abs(p);
  ensureParent(a);
  vfs.files.set(a, { data: toData(data, encoding), mtimeMs: Date.now() });
  changed(a);
}

function readFileSync(p, encoding) {
  const a = abs(p);
  const f = vfs.files.get(a);
  if (!f) throw enoent(a, 'open');
  const enc = typeof encoding === 'string' ? encoding : encoding?.encoding;
  return enc ? f.data.toString(enc) : Buffer.from(f.data);
}

function statSync(p) {
  const a = abs(p);
  const f = vfs.files.get(a);
  if (f) return { size: f.data.length, mtimeMs: f.mtimeMs, mtime: new Date(f.mtimeMs), isFile: () => true, isDirectory: () => false };
  if (vfs.dirs.has(a)) return { size: 0, mtimeMs: 0, mtime: new Date(0), isFile: () => false, isDirectory: () => true };
  throw enoent(a, 'stat');
}

function unlinkSync(p) {
  const a = abs(p);
  if (!vfs.files.delete(a)) throw enoent(a, 'unlink');
  changed(a, true);
}

function renameSync(from, to) {
  const a = abs(from); const b = abs(to);
  const f = vfs.files.get(a);
  if (!f) throw enoent(a, 'rename');
  ensureParent(b);
  vfs.files.delete(a); changed(a, true);
  vfs.files.set(b, f); changed(b);
}

function copyFileSync(from, to) {
  const f = vfs.files.get(abs(from));
  if (!f) throw enoent(abs(from), 'copyfile');
  writeFileSync(to, f.data);
}

function readdirSync(p) {
  const a = abs(p);
  if (!vfs.dirs.has(a)) throw enoent(a, 'scandir');
  const prefix = a === '/' ? '/' : `${a}/`;
  const names = new Set();
  for (const k of [...vfs.files.keys(), ...vfs.dirs]) {
    if (k.startsWith(prefix) && k !== a) names.add(k.slice(prefix.length).split('/')[0]);
  }
  return [...names].sort();
}

function rmSync(p, { recursive = false, force = false } = {}) {
  const a = abs(p);
  if (vfs.files.has(a)) { vfs.files.delete(a); changed(a, true); return; }
  if (vfs.dirs.has(a)) {
    if (!recursive) throw new Error(`EISDIR: ${a}`);
    const prefix = `${a}/`;
    for (const k of [...vfs.files.keys()]) if (k.startsWith(prefix)) { vfs.files.delete(k); changed(k, true); }
    for (const d of [...vfs.dirs]) if (d === a || d.startsWith(prefix)) vfs.dirs.delete(d);
    return;
  }
  if (!force) throw enoent(a, 'rm');
}

let tmpCounter = 0;
function mkdtempSync(prefix) {
  tmpCounter += 1;
  const d = `${prefix}${Date.now().toString(36)}${tmpCounter}`;
  mkdirSync(d);
  return abs(d);
}

// ---- 檔案描述元（讀取檔頭檢查影片格式） ----
const fds = new Map();
let nextFd = 10;
function openSync(p) {
  const a = abs(p);
  if (!vfs.files.has(a)) throw enoent(a, 'open');
  nextFd += 1;
  fds.set(nextFd, a);
  return nextFd;
}
function readSync(fd, buffer, offset, length, position) {
  const f = vfs.files.get(fds.get(fd));
  if (!f) throw new Error('EBADF');
  const start = position ?? 0;
  const chunk = f.data.subarray(start, Math.min(f.data.length, start + length));
  buffer.set(chunk, offset);
  return chunk.length;
}
function closeSync(fd) { fds.delete(fd); }

/** 讀取串流：以 1 MB 區塊非同步送出 data 事件 */
function createReadStream(p, opts = {}) {
  const s = new EventEmitter();
  const a = abs(p);
  setTimeout(() => {
    const f = vfs.files.get(a);
    if (!f) { s.emit('error', enoent(a, 'open')); return; }
    const start = opts.start ?? 0;
    const end = opts.end !== undefined ? opts.end + 1 : f.data.length;
    let off = start;
    const step = () => {
      if (off >= end) { s.emit('end'); s.emit('close'); return; }
      const next = Math.min(end, off + 1024 * 1024);
      s.emit('data', f.data.subarray(off, next));
      off = next;
      setTimeout(step, 0);
    };
    step();
  }, 0);
  s.pipe = () => { throw new Error('串流 pipe 未支援（瀏覽器展示版）'); };
  return s;
}

const promises = {
  unlink: async (p) => unlinkSync(p),
  readFile: async (p, enc) => readFileSync(p, enc),
  writeFile: async (p, d, enc) => writeFileSync(p, d, enc),
  stat: async (p) => statSync(p),
  mkdir: async (p) => mkdirSync(p),
  rm: async (p, o) => rmSync(p, o),
  rename: async (a, b) => renameSync(a, b),
  readdir: async (p) => readdirSync(p),
  copyFile: async (a, b) => copyFileSync(a, b),
};

module.exports = {
  existsSync, mkdirSync, writeFileSync, readFileSync, statSync, unlinkSync, renameSync, copyFileSync,
  readdirSync, rmSync, mkdtempSync, openSync, readSync, closeSync, createReadStream, promises,
  constants: { F_OK: 0, R_OK: 4 },
  __vfs: vfs,
};
