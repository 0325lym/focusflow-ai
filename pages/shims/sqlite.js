'use strict';
/**
 * node:sqlite 的 DatabaseSync 瀏覽器版。
 * 後端 store.js 只用到固定幾種 SQL（建表、upsert、依 _id 刪除、清空、全表讀取、交易），
 * 這裡以記憶體 Map 實作同樣的語意；異動的列記錄在 __shared.dirty，由 Service Worker 寫回 IndexedDB。
 */
const tableOf = (sql) => {
  const m = /"([^"]+)"/.exec(sql);
  if (!m) throw new Error(`sqlite shim: 無法解析資料表：${sql}`);
  return m[1];
};

const shared = {
  tables: new Map(), // 表名 -> Map(_id -> JSON 字串)
  dirty: new Map(), // 表名 -> Set(_id)
  onChange: null,
};

class DatabaseSync {
  constructor() {
    this.s = shared;
    this.journal = null; // 交易期間的變更前值：key -> 舊值（undefined 表示原本不存在）
  }

  _table(name) {
    if (!this.s.tables.has(name)) this.s.tables.set(name, new Map());
    return this.s.tables.get(name);
  }

  _mark(table, id) {
    if (!this.s.dirty.has(table)) this.s.dirty.set(table, new Set());
    this.s.dirty.get(table).add(id);
    if (this.s.onChange) this.s.onChange();
  }

  _remember(table, id) {
    if (!this.journal) return;
    const key = `${table}\u0000${id}`;
    if (!this.journal.has(key)) this.journal.set(key, { table, id, prev: this._table(table).get(id) });
  }

  _set(table, id, data) {
    this._remember(table, id);
    this._table(table).set(id, data);
    this._mark(table, id);
  }

  _del(table, id) {
    if (!this._table(table).has(id)) return;
    this._remember(table, id);
    this._table(table).delete(id);
    this._mark(table, id);
  }

  exec(sql) {
    const s = sql.trim().toUpperCase();
    if (s.startsWith('PRAGMA')) return;
    if (s.startsWith('CREATE TABLE')) { this._table(tableOf(sql)); return; }
    if (s === 'BEGIN') { this.journal = new Map(); return; }
    if (s === 'COMMIT') { this.journal = null; return; }
    if (s === 'ROLLBACK') {
      const j = this.journal;
      this.journal = null;
      if (j) {
        for (const { table, id, prev } of [...j.values()].reverse()) {
          if (prev === undefined) this._table(table).delete(id); else this._table(table).set(id, prev);
          this._mark(table, id);
        }
      }
      return;
    }
    throw new Error(`sqlite shim: 不支援的 SQL：${sql}`);
  }

  prepare(sql) {
    const s = sql.trim();
    const S = s.toUpperCase();
    if (S.startsWith('SELECT 1')) return { get: () => ({ ok: 1 }), all: () => [{ ok: 1 }], run: () => ({}) };
    const table = tableOf(s);
    if (S.startsWith('INSERT INTO')) return { run: (id, data) => { this._set(table, String(id), data); return { changes: 1 }; } };
    if (S.startsWith('DELETE FROM') && S.includes('WHERE')) return { run: (id) => { this._del(table, String(id)); return { changes: 1 }; } };
    if (S.startsWith('DELETE FROM')) {
      return {
        run: () => {
          for (const id of [...this._table(table).keys()]) this._del(table, id);
          return { changes: 1 };
        },
      };
    }
    if (S.startsWith('SELECT')) return { all: () => [...this._table(table).entries()].map(([_id, data]) => ({ _id, data })) };
    throw new Error(`sqlite shim: 不支援的 SQL：${sql}`);
  }

  close() {}
}

module.exports = { DatabaseSync, __shared: shared };
