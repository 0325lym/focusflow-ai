'use strict';
/**
 * 影片處理狀態機（圖 7-4-3）與處理佇列（videoProcessingQueue）。
 * queued → processing → completed | failed；只有 failed 可重試回 queued。
 * 每個 webhook 都檢查前置狀態，重送保持冪等；其他轉換回 409 VIDEO_PROCESSING_TRANSITION_INVALID。
 */
const path = require('node:path');
const fs = require('node:fs');
const { fork } = require('node:child_process');
const config = require('../config');
const { getDb } = require('../db');
const { E } = require('../utils/errors');
const faqCache = require('./faqCache.service');
const notifications = require('./notification.service');
const youtube = require('./youtubeUpload.service');

const invalid = (from, action) => E.conflict('VIDEO_PROCESSING_TRANSITION_INVALID', `影片目前為 ${from}，不可執行 ${action}`);

function getVideoOr404(videoId) {
  const v = getDb().videos.findById(videoId);
  if (!v) throw E.notFound('VIDEO_NOT_FOUND', '找不到影片');
  return v;
}

function coursesContaining(videoId) {
  return getDb().courses.find((c) => (c.videoIds || []).includes(videoId));
}

function start(videoId) {
  const v = getVideoOr404(videoId);
  const st = v.processing?.status;
  if (st === 'processing') return v; // 重送 start 只回應目前狀態，不重複計次
  if (st !== 'queued') throw invalid(st, 'start');
  return getDb().videos.update(videoId, (d) => {
    d.processing = { ...d.processing, status: 'processing', stage: 'starting', startedAt: new Date().toISOString(), attempts: (d.processing.attempts || 0) + 1, error: null };
  });
}

function setStage(videoId, stage) {
  const v = getVideoOr404(videoId);
  if (v.processing?.status !== 'processing') throw invalid(v.processing?.status, 'stage');
  return getDb().videos.update(videoId, (d) => { d.processing.stage = stage; });
}

/** 發布步驟：Pipeline 產物寫入片段集合（只在 processing 時接受） */
function publishSegments(videoId, { segments, contract: ctr }) {
  const v = getVideoOr404(videoId);
  if (v.processing?.status !== 'processing') throw invalid(v.processing?.status, 'publish');
  if (!Array.isArray(segments) || !segments.length) throw E.badRequest('SEGMENTS_EMPTY', '沒有可寫入的片段');
  const db = getDb();
  db.store.transaction(() => {
    db.segments.deleteMany({ videoId });
    segments.forEach((s, i) => {
      db.segments.insert({
        videoId,
        courseId: v.courseId,
        chunkId: `${videoId}-${String(i).padStart(4, '0')}`,
        order: i,
        startSec: Number(s.startSec) || 0,
        endSec: Number(s.endSec) || 0,
        text: String(s.text || ''),
        embedding: s.embedding,
        embeddingModel: ctr.model,
        embeddingDims: ctr.dims,
        embeddingProvider: ctr.provider,
      });
    });
  });
  // 片段換了，舊的重點摘要就對不上，清除後在下次查看時重算
  return db.videos.update(videoId, { segmentCount: segments.length, summary: null });
}

function afterComplete(video) {
  // 依序：清除課程 FAQ 快取 → 通知修課學生 → 排程 YouTube 上傳
  faqCache.invalidateCourses(coursesContaining(video._id).map((c) => c._id));
  notifications.notifyVideoReady(video);
  if (video.source?.type === 'upload' && youtube.enabled() && !video.youtubeUpload?.status) {
    scheduleYoutubeUpload(video._id);
  }
}

function complete(videoId, { durationSec } = {}) {
  const v = getVideoOr404(videoId);
  const st = v.processing?.status;
  if (st === 'completed') { afterComplete(v); return v; } // 重送：重新執行後續處理（冪等）
  if (st !== 'processing') throw invalid(st, 'complete');
  const db = getDb();
  const segCount = db.segments.count({ videoId });
  if (!segCount) throw E.conflict('VIDEO_SEGMENTS_MISSING', '尚未寫入任何片段，不可標記完成');
  const updated = db.videos.update(videoId, (d) => {
    d.processing = { ...d.processing, status: 'completed', stage: 'done', completedAt: new Date().toISOString(), error: null };
    d.segmentCount = segCount;
    if (Number(durationSec) > 0) d.durationSec = Math.round(Number(durationSec));
  });
  afterComplete(updated);
  return updated;
}

function fail(videoId, { error } = {}) {
  const v = getVideoOr404(videoId);
  const st = v.processing?.status;
  if (st === 'failed') return v; // 重送 fail 保留第一次的失敗原因
  if (st !== 'queued' && st !== 'processing') throw invalid(st, 'fail');
  const updated = getDb().videos.update(videoId, (d) => {
    d.processing = { ...d.processing, status: 'failed', stage: 'failed', failedAt: new Date().toISOString(), error: String(error || '處理失敗').slice(0, 500) };
  });
  notifications.notifyVideoFailed(updated);
  return updated;
}

/** 重試：只有 failed 可回到 queued；本機來源檔已不存在時拒絕（E6） */
function retry(videoId) {
  const v = getVideoOr404(videoId);
  if (v.processing?.status !== 'failed') throw invalid(v.processing?.status, 'retry');
  if (v.source?.type === 'upload' && !v.transcript) {
    const p = v.source.filePath ? path.join(config.uploadDir, v.source.filePath) : null;
    if (!p || !fs.existsSync(p)) throw E.conflict('VIDEO_SOURCE_MISSING', '重試所需的本機來源檔已不存在，請重新上傳影片');
  }
  const updated = getDb().videos.update(videoId, (d) => {
    d.processing = { status: 'queued', stage: 'queued', attempts: d.processing.attempts || 0, queuedAt: new Date().toISOString(), startedAt: null, completedAt: null, failedAt: null, error: null };
  });
  enqueue(videoId);
  return updated;
}

// ---------------- 處理佇列：限制同時執行數量，以子程序執行 Pipeline ----------------
const queue = [];
const running = new Map(); // videoId -> child
let paused = false;

function enqueue(videoId) {
  if (running.has(videoId) || queue.includes(videoId)) return;
  queue.push(videoId);
  setImmediate(pump);
}

function pump() {
  if (paused) return;
  while (running.size < config.pipeline.concurrency && queue.length) {
    const videoId = queue.shift();
    const v = getDb().videos.findById(videoId);
    if (!v || v.processing?.status !== 'queued') continue;
    runWorker(videoId);
  }
}

function runWorker(videoId) {
  const workerPath = path.join(__dirname, '..', 'pipeline', 'worker.js');
  const child = fork(workerPath, [videoId], {
    env: {
      ...process.env,
      FOCUSFLOW_API_BASE: `http://127.0.0.1:${process.env.FOCUSFLOW_ACTUAL_PORT || config.port}/api/v1`,
      PROCESSING_SECRET: config.processingSecret,
    },
    execArgv: ['--no-warnings=ExperimentalWarning'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  running.set(videoId, child);
  const logs = [];
  const collect = (buf) => { logs.push(String(buf)); if (logs.length > 50) logs.shift(); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  child.on('exit', (code) => {
    running.delete(videoId);
    const v = getDb().videos.findById(videoId);
    if (v && ['queued', 'processing'].includes(v.processing?.status)) {
      try { fail(videoId, { error: `語音轉錄程序異常結束（exit ${code}）${logs.join('').slice(-200)}` }); } catch { /* ignore */ }
    }
    setImmediate(pump);
  });
}

function snapshot() {
  return { concurrency: config.pipeline.concurrency, running: [...running.keys()], waiting: [...queue] };
}

/** 開機復原：queued 重新排入；processing（程序已中斷）標記失敗 */
function recoverOnBoot() {
  const db = getDb();
  for (const v of db.videos.find((x) => ['queued', 'processing'].includes(x.processing?.status))) {
    if (v.processing.status === 'queued') enqueue(v._id);
    else fail(v._id, { error: '處理中斷（伺服器重新啟動），請按「重試處理」' });
  }
  for (const v of db.videos.find((x) => x.youtubeUpload?.status === 'uploading')) {
    db.videos.update(v._id, (d) => { d.youtubeUpload = { ...d.youtubeUpload, status: 'failed', retrySafe: false, error: '上傳逾時未完成，可能已上傳成功，請先到 YouTube Studio 確認', failedAt: new Date().toISOString() }; });
  }
}

function pause(v = true) { paused = v; if (!v) pump(); }

// ---------------- YouTube 自動上傳（課程影片） ----------------
function scheduleYoutubeUpload(videoId) {
  const db = getDb();
  // 條件更新搶佔：尚無 youtubeVideoId 且不在 uploading 才開始，避免重複上傳
  const claimed = db.videos.updateIf(videoId,
    (d) => d.source?.type === 'upload' && !d.youtubeUpload?.youtubeVideoId && d.youtubeUpload?.status !== 'uploading',
    (d) => {
      d.youtubeUpload = {
        ...(d.youtubeUpload || {}), status: 'uploading', attemptCount: (d.youtubeUpload?.attemptCount || 0) + 1,
        lastAttemptAt: new Date().toISOString(), error: null,
      };
    });
  if (!claimed) return false;
  const filePath = claimed.source.filePath ? path.join(config.uploadDir, claimed.source.filePath) : null;
  youtube.uploadFile({ filePath, title: claimed.title, description: 'FocusFlow 課程影片（不公開）' })
    .then((r) => {
      db.videos.update(videoId, (d) => {
        d.youtubeUpload = { ...d.youtubeUpload, status: 'uploaded', uploadedAt: new Date().toISOString(), youtubeVideoId: r.youtubeVideoId, youtubeUrl: r.youtubeUrl, privacy: r.privacy, simulated: !!r.simulated, error: null };
      });
    })
    .catch((err) => {
      if (!db.videos.findById(videoId)) return;
      db.videos.update(videoId, (d) => {
        d.youtubeUpload = { ...d.youtubeUpload, status: 'failed', failedAt: new Date().toISOString(), error: String(err.message).slice(0, 300), retrySafe: !!err.retrySafe };
      });
    });
  return true;
}

module.exports = {
  start, setStage, publishSegments, complete, fail, retry, enqueue, snapshot, recoverOnBoot, pause,
  scheduleYoutubeUpload, coursesContaining, getVideoOr404,
};
