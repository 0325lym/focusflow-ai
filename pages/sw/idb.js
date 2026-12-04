'use strict';
/**
 * IndexedDB 持久化：rows（資料表列）與 files（虛擬檔案）。
 * 啟動時整批載入記憶體；之後只寫回有異動的列與檔案。
 */
const { Buffer } = require('../shims/buffer');
const path = require('../shims/path');

const DB_NAME = 'focusflow-demo';
const SEP = '\u0000';
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('rows')) db.createObjectStore('rows');
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

const reqP = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const txDone = (tx) => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('IndexedDB 交易中止')); });

async function load(vfs, shared) {
  const db = await open();
  const tx = db.transaction(['rows', 'files'], 'readonly');
  const rows = tx.objectStore('rows');
  const files = tx.objectStore('files');
  const [rowKeys, rowVals, fileKeys, fileVals] = await Promise.all([
    reqP(rows.getAllKeys()), reqP(rows.getAll()), reqP(files.getAllKeys()), reqP(files.getAll()),
  ]);
  shared.tables.clear();
  rowKeys.forEach((k, i) => {
    const [table, id] = String(k).split(SEP);
    if (!shared.tables.has(table)) shared.tables.set(table, new Map());
    shared.tables.get(table).set(id, rowVals[i]);
  });
  vfs.files.clear();
  fileKeys.forEach((k, i) => {
    const v = fileVals[i];
    const p = String(k);
    vfs.files.set(p, { data: Buffer.from(v.data), mtimeMs: v.mtimeMs || Date.now() });
    for (let d = path.dirname(p); d && !vfs.dirs.has(d); d = path.dirname(d)) vfs.dirs.add(d);
  });
  shared.dirty.clear();
  vfs.dirty.clear();
  vfs.deleted.clear();
  return { rows: rowKeys.length, files: fileKeys.length };
}

let chain = Promise.resolve();
let pending = 0;

/** 寫回目前所有異動（依序執行，不會同時開兩個寫入交易） */
function flush(vfs, shared) {
  pending += 1;
  chain = chain.then(async () => {
    const dirtyRows = shared.dirty;
    shared.dirty = new Map();
    const dirtyFiles = vfs.dirty; vfs.dirty = new Set();
    const deletedFiles = vfs.deleted; vfs.deleted = new Set();
    if (!dirtyRows.size && !dirtyFiles.size && !deletedFiles.size) return;
    const db = await open();
    const tx = db.transaction(['rows', 'files'], 'readwrite');
    const rows = tx.objectStore('rows');
    const files = tx.objectStore('files');
    for (const [table, ids] of dirtyRows) {
      const t = shared.tables.get(table);
      for (const id of ids) {
        const v = t && t.get(id);
        if (v === undefined) rows.delete(table + SEP + id); else rows.put(v, table + SEP + id);
      }
    }
    for (const p of deletedFiles) files.delete(p);
    for (const p of dirtyFiles) {
      const f = vfs.files.get(p);
      if (f) files.put({ data: new Uint8Array(f.data), mtimeMs: f.mtimeMs }, p);
    }
    await txDone(tx);
  }).catch((err) => {
    console.error('[demo] 寫入 IndexedDB 失敗', err);
  }).finally(() => { pending -= 1; });
  return chain;
}

const isFlushing = () => pending > 0;

module.exports = { load, flush, isFlushing };
