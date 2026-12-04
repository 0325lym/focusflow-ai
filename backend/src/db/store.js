'use strict';
/**
 * 文件型資料儲存層（Document Store）。
 *
 * 手冊的正式環境使用 MongoDB Atlas + Mongoose；本機版以 Node 內建 SQLite（node:sqlite）
 * 保存「集合（collection）→ JSON 文件」，對外提供類似 Mongo 的操作介面，
 * 讓 service 層維持 routes → services → models 的分層，不直接碰 SQL。
 *
 * 每個集合一張表（_id TEXT PRIMARY KEY, data TEXT），啟動時載入記憶體快取，
 * 寫入同步落地（DatabaseSync），單執行緒下每個操作天然具原子性，
 * updateIf() 提供條件式更新（compare-and-set），用於狀態機與冪等保護。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

let counter = crypto.randomInt(0, 0xffffff);
function newId() {
  // 與 MongoDB ObjectId 相同長度的 24 位十六進位字串：4 bytes 時間 + 5 bytes 隨機 + 3 bytes 計數
  const ts = Math.floor(Date.now() / 1000).toString(16).padStart(8, '0');
  const rand = crypto.randomBytes(5).toString('hex');
  counter = (counter + 1) % 0xffffff;
  return ts + rand + counter.toString(16).padStart(6, '0');
}

function isValidId(id) {
  return typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);
}

const clone = (v) => (v === undefined ? undefined : structuredClone(v));

function matches(doc, query) {
  if (!query) return true;
  if (typeof query === 'function') return !!query(doc);
  for (const [k, expected] of Object.entries(query)) {
    const actual = k.includes('.') ? k.split('.').reduce((o, p) => (o == null ? undefined : o[p]), doc) : doc[k];
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
      if ('$in' in expected) { if (!expected.$in.includes(actual)) return false; continue; }
      if ('$ne' in expected) { if (actual === expected.$ne) return false; continue; }
      if ('$exists' in expected) { if ((actual !== undefined && actual !== null) !== expected.$exists) return false; continue; }
    }
    if (actual !== expected) return false;
  }
  return true;
}

function sortDocs(docs, sort) {
  if (!sort) return docs;
  const keys = Object.entries(sort);
  return docs.sort((a, b) => {
    for (const [k, dir] of keys) {
      const av = a[k]; const bv = b[k];
      if (av === bv) continue;
      if (av === undefined || av === null) return 1;
      if (bv === undefined || bv === null) return -1;
      return (av < bv ? -1 : 1) * (dir < 0 ? -1 : 1);
    }
    return 0;
  });
}

class Collection {
  constructor(store, name) {
    this.store = store;
    this.name = name;
    const db = store.db;
    const t = `"c_${name.replace(/[^a-zA-Z0-9_]/g, '_')}"`;
    db.exec(`CREATE TABLE IF NOT EXISTS ${t} (_id TEXT PRIMARY KEY, data TEXT NOT NULL)`);
    this.stmtUpsert = db.prepare(`INSERT INTO ${t} (_id, data) VALUES (?, ?) ON CONFLICT(_id) DO UPDATE SET data = excluded.data`);
    this.stmtDelete = db.prepare(`DELETE FROM ${t} WHERE _id = ?`);
    this.stmtDeleteAll = db.prepare(`DELETE FROM ${t}`);
    this.cache = new Map();
    for (const row of db.prepare(`SELECT _id, data FROM ${t}`).all()) {
      try { this.cache.set(row._id, JSON.parse(row.data)); } catch { /* 損毀列略過 */ }
    }
  }

  _write(doc) {
    this.stmtUpsert.run(doc._id, JSON.stringify(doc));
    this.cache.set(doc._id, doc);
  }

  insert(doc) {
    const now = new Date().toISOString();
    const d = { ...clone(doc), _id: doc._id || newId(), createdAt: doc.createdAt || now, updatedAt: now };
    if (this.cache.has(d._id)) throw new Error(`duplicate _id in ${this.name}`);
    this._write(d);
    return clone(d);
  }

  insertMany(docs) {
    return this.store.transaction(() => docs.map((d) => this.insert(d)));
  }

  findById(id) {
    if (!id) return null;
    const d = this.cache.get(String(id));
    return d ? clone(d) : null;
  }

  /** 唯讀快速路徑：回傳快取參照（呼叫端不得修改），用於向量檢索等熱路徑 */
  scan(query) {
    const out = [];
    for (const d of this.cache.values()) if (matches(d, query)) out.push(d);
    return out;
  }

  find(query, opts = {}) {
    let docs = this.scan(query);
    docs = sortDocs(docs.slice(), opts.sort);
    if (opts.skip) docs = docs.slice(opts.skip);
    if (opts.limit) docs = docs.slice(0, opts.limit);
    return docs.map(clone);
  }

  findOne(query, opts = {}) {
    if (opts.sort) return this.find(query, { ...opts, limit: 1 })[0] || null;
    for (const d of this.cache.values()) if (matches(d, query)) return clone(d);
    return null;
  }

  count(query) {
    if (!query) return this.cache.size;
    let n = 0;
    for (const d of this.cache.values()) if (matches(d, query)) n += 1;
    return n;
  }

  /** patch 可為物件（淺層合併）或函式（直接修改草稿） */
  update(id, patch) {
    const cur = this.cache.get(String(id));
    if (!cur) return null;
    const draft = clone(cur);
    if (typeof patch === 'function') patch(draft); else Object.assign(draft, clone(patch));
    draft._id = cur._id;
    draft.createdAt = cur.createdAt;
    draft.updatedAt = new Date().toISOString();
    this._write(draft);
    return clone(draft);
  }

  /** 改寫建立時間（僅供示範資料／測試回填歷史紀錄使用） */
  restamp(id, createdAt) {
    const cur = this.cache.get(String(id));
    if (!cur) return null;
    const d = { ...clone(cur), createdAt, updatedAt: createdAt };
    this._write(d);
    return clone(d);
  }

  /** 條件式更新：cond(doc) 為真才套用；否則回傳 null（不寫入） */
  updateIf(id, cond, patch) {
    const cur = this.cache.get(String(id));
    if (!cur || !cond(cur)) return null;
    return this.update(id, patch);
  }

  updateMany(query, patch) {
    const ids = this.scan(query).map((d) => d._id);
    this.store.transaction(() => { for (const id of ids) this.update(id, patch); });
    return ids.length;
  }

  delete(id) {
    if (!this.cache.has(String(id))) return false;
    this.stmtDelete.run(String(id));
    this.cache.delete(String(id));
    return true;
  }

  deleteMany(query) {
    const ids = this.scan(query).map((d) => d._id);
    this.store.transaction(() => { for (const id of ids) this.delete(id); });
    return ids.length;
  }

  clear() {
    this.stmtDeleteAll.run();
    this.cache.clear();
  }
}

class Store {
  constructor(file) {
    this.file = file;
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.collections = new Map();
    this.txDepth = 0;
  }

  collection(name) {
    if (!this.collections.has(name)) this.collections.set(name, new Collection(this, name));
    return this.collections.get(name);
  }

  transaction(fn) {
    if (this.txDepth > 0) return fn();
    this.txDepth += 1;
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (err) {
      this.db.exec('ROLLBACK');
      // 回滾後重新載入受影響的快取，維持與資料庫一致
      for (const c of this.collections.values()) {
        c.cache.clear();
        const t = `"c_${c.name.replace(/[^a-zA-Z0-9_]/g, '_')}"`;
        for (const row of this.db.prepare(`SELECT _id, data FROM ${t}`).all()) c.cache.set(row._id, JSON.parse(row.data));
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  ping() {
    return this.db.prepare('SELECT 1 AS ok').get().ok === 1;
  }

  close() {
    try { this.db.close(); } catch { /* ignore */ }
  }
}

module.exports = { Store, newId, isValidId };
