'use strict';
/** 精簡 EventEmitter（檔案串流與模擬子程序使用） */
class EventEmitter {
  constructor() { this._ev = new Map(); }

  on(name, fn) {
    if (!this._ev.has(name)) this._ev.set(name, []);
    this._ev.get(name).push(fn);
    return this;
  }

  once(name, fn) {
    const w = (...a) => { this.off(name, w); fn(...a); };
    return this.on(name, w);
  }

  off(name, fn) {
    const l = this._ev.get(name);
    if (l) this._ev.set(name, l.filter((x) => x !== fn));
    return this;
  }

  removeListener(name, fn) { return this.off(name, fn); }

  emit(name, ...args) {
    const l = this._ev.get(name);
    if (!l || !l.length) return false;
    for (const fn of l.slice()) fn(...args);
    return true;
  }
}

module.exports = EventEmitter;
module.exports.EventEmitter = EventEmitter;
