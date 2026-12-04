'use strict';
/**
 * child_process 瀏覽器版：fork(worker.js) 改為在同一個 Service Worker 內執行 Pipeline，
 * 對外仍提供 stdout / stderr / exit 事件，讓 videoProcessing.service 不需修改。
 */
const EventEmitter = require('./events');

function fork(_modulePath, args = [], opts = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = Math.floor(Math.random() * 1e6);
  child.kill = () => {};
  const env = opts.env || {};
  setTimeout(() => {
    // 延遲載入，避免與 videoProcessing.service 互相引用
    // eslint-disable-next-line global-require
    const { runJob } = require('../../backend/src/pipeline/worker');
    runJob(args[0], { apiBase: env.FOCUSFLOW_API_BASE, secret: env.PROCESSING_SECRET })
      .then(() => child.emit('exit', 0))
      .catch((err) => { child.stderr.emit('data', String(err && err.message)); child.emit('exit', 1); });
  }, 0);
  return child;
}

function spawn() {
  throw new Error('瀏覽器展示版無法執行外部指令（WHISPER_COMMAND）');
}

module.exports = { fork, spawn, exec: spawn, execFile: spawn };
