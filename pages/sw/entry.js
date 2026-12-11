'use strict';
/**
 * FocusFlow AI 瀏覽器展示版的 Service Worker。
 * 把整個後端（backend/src）跑在 Service Worker 裡：攔截 /api、/uploads 請求，交給同一套 routes / services 處理，
 * 資料存在 IndexedDB。外部服務（Gemini、LINE、SMTP、YouTube）一律使用後端內建的本機模擬。
 * 以 require 依序載入，確保全域物件與環境變數在後端模組初始化前就緒。
 */
/* eslint-disable no-restricted-globals */
require('../shims/globals');

const fsShim = require('../shims/fs');
const sqliteShim = require('../shims/sqlite');
const express = require('../shims/express');
const idb = require('./idb');

const SCOPE = self.registration.scope; // 例如 https://user.github.io/focusflow-ai/
const BASE_PATH = new URL(SCOPE).pathname;
const INTERNAL_ORIGIN = 'http://127.0.0.1:4000';

Object.assign(process.env, {
  NODE_ENV: 'development',
  FOCUSFLOW_SKIP_ENV_FILE: '1',
  FOCUSFLOW_NO_AUTO_SEED: '1',
  FOCUSFLOW_ACTUAL_PORT: '4000',
  APP_BASE_URL: SCOPE.replace(/\/$/, ''),
  CORS_ORIGINS: self.location.origin,
  DATA_DIR: './data',
  JWT_SECRET: 'focusflow-pages-demo-jwt',
  PROCESSING_SECRET: 'focusflow-pages-demo-processing',
  GEMINI_API_KEY: '',
  LINE_CHANNEL_ACCESS_TOKEN: '',
  SMTP_HOST: '',
  DEV_TOOLS_ENABLED: 'true',
  DEV_MAIL_OUTBOX: 'true',
  YOUTUBE_UPLOAD_MODE: 'mock',
  UPLOAD_MAX_MB: '50',
  PIPELINE_STAGE_DELAY_MS: '700',
});

// ---------------- 背景工作追蹤：有計時器或處理中的請求時延長 Service Worker 生命週期 ----------------
const nativeSetTimeout = self.setTimeout.bind(self);
const nativeClearTimeout = self.clearTimeout.bind(self);
const pendingTimers = new Set();
self.setTimeout = (fn, ms, ...args) => {
  const id = nativeSetTimeout(() => { pendingTimers.delete(id); if (typeof fn === 'function') fn(...args); }, ms);
  if ((ms || 0) <= 120000) pendingTimers.add(id);
  return id;
};
self.clearTimeout = (id) => { pendingTimers.delete(id); nativeClearTimeout(id); };
const sleep = (ms) => new Promise((r) => nativeSetTimeout(r, ms));

let activeRequests = 0;
let backend = null; // { app, processing, seed }

const flush = () => idb.flush(fsShim.__vfs, sqliteShim.__shared);
let flushTimer = null;
function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = nativeSetTimeout(() => { flushTimer = null; flush(); }, 300);
}
fsShim.__vfs.onChange = scheduleFlush;
sqliteShim.__shared.onChange = scheduleFlush;

function busy() {
  if (activeRequests > 0 || pendingTimers.size > 0 || idb.isFlushing() || flushTimer) return true;
  const snap = backend?.processing.snapshot();
  return !!(snap && (snap.running.length || snap.waiting.length));
}

async function idle(maxMs = 270000) {
  const end = Date.now() + maxMs;
  await sleep(50);
  while (Date.now() < end && busy()) await sleep(250);
  await flush();
}

// ---------------- 後端內部呼叫（Pipeline webhook、LINE 模擬器）直接在本程序處理 ----------------
const nativeFetch = self.fetch.bind(self);
self.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url && url.startsWith(`${INTERNAL_ORIGIN}/`)) return handleBackend(new Request(input, init));
  return nativeFetch(input, init);
};

// ---------------- 啟動 ----------------
let ready = null;
function init() {
  if (!ready) {
    ready = (async () => {
      const loaded = await idb.load(fsShim.__vfs, sqliteShim.__shared);
      const { createApp } = require('../../backend/src/app');
      const { getDb } = require('../../backend/src/db');
      const processing = require('../../backend/src/services/videoProcessing.service');
      const seed = require('../../backend/src/scripts/seedDemo');
      if (!getDb().users.count()) {
        console.log('[demo] 建立示範資料……');
        await seed.ensureBaseline({ log: console.log });
      }
      backend = { app: createApp(), processing, seed };
      processing.recoverOnBoot();
      require('../../backend/src/services/eval.service').recoverInterrupted();
      await flush();
      console.log('[demo] 後端已就緒', loaded);
    })();
    ready.catch((err) => { console.error('[demo] 啟動失敗', err); ready = null; });
  }
  return ready;
}

const jsonResponse = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

async function resetDemo() {
  backend.processing.pause(true);
  try {
    await backend.seed.ensureBaseline({ log: console.log, reset: true });
  } finally {
    backend.processing.pause(false);
  }
  await flush();
  return jsonResponse(200, { success: true, data: { reset: true } });
}

async function handleBackend(request) {
  try {
    await init();
  } catch (err) {
    return jsonResponse(503, { success: false, error: { code: 'DEMO_BOOT_FAILED', message: `展示環境啟動失敗：${err.message}` } });
  }
  const url = new URL(request.url);
  let p = url.pathname;
  if (p.startsWith(BASE_PATH)) p = p.slice(BASE_PATH.length - 1);
  activeRequests += 1;
  try {
    if (p === '/__demo/status') return jsonResponse(200, { success: true, data: { ready: true } });
    if (p === '/__demo/reset' && request.method === 'POST') return await resetDemo();
    return await express.dispatch(backend.app, request, { basePath: BASE_PATH });
  } catch (err) {
    console.error('[demo] 請求處理失敗', err);
    return jsonResponse(500, { success: false, error: { code: 'INTERNAL_ERROR', message: '系統發生錯誤，請稍後再試' } });
  } finally {
    activeRequests -= 1;
    scheduleFlush();
  }
}

// ---------------- Service Worker 事件 ----------------
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(init().catch(() => {}));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (event.data === 'claim') event.waitUntil(self.clients.claim());
});

const BACKEND_PATH = /^\/(api\/|uploads\/|health$|__demo\/)/;

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  let p = url.pathname;
  if (p.startsWith(BASE_PATH)) p = p.slice(BASE_PATH.length - 1);
  if (!BACKEND_PATH.test(p)) return; // 網頁與靜態資源照常由 GitHub Pages 提供
  event.respondWith(handleBackend(event.request));
  event.waitUntil(idle());
});
