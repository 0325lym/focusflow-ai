'use strict';
/** Service Worker 內模擬 Node 全域物件：Buffer、process、setImmediate */
const { Buffer } = require('./buffer');

const g = globalThis;
g.global = g;
g.Buffer = Buffer;
if (!g.setImmediate) {
  g.setImmediate = (fn, ...args) => setTimeout(fn, 0, ...args);
  g.clearImmediate = (id) => clearTimeout(id);
}

const started = Date.now();
g.process = {
  env: {},
  argv: ['browser', 'focusflow-sw'],
  platform: 'browser',
  version: 'v22.13.0',
  versions: { node: '22.13.0' },
  pid: 1,
  cwd: () => '/app',
  exit: () => {},
  on: () => g.process,
  once: () => g.process,
  off: () => g.process,
  emitWarning: () => {},
  nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
  uptime: () => (Date.now() - started) / 1000,
  memoryUsage: () => ({ rss: 0, heapUsed: 0, heapTotal: 0, external: 0 }),
  hrtime: Object.assign(() => [0, 0], { bigint: () => BigInt(Math.round(performance.now() * 1e6)) }),
  loadEnvFile: () => {},
};
