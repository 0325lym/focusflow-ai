'use strict';
/**
 * 系統服務狀態（systemStatus / runtimeDiagnostics）：以本程序可觀察的事實組出
 * 資料庫、AI 問答、LINE Bot、語音轉文字 Pipeline、YouTube 上傳、寄信服務的狀態。
 * 外部服務異常時標示異常，不視為正常（UC-09 E4）。
 */
const config = require('../config');
const { getDb } = require('../db');
const embedding = require('./embedding.service');
const answerGen = require('./answerGeneration.service');
const youtube = require('./youtubeUpload.service');
const mailer = require('./mailer.service');
const processing = require('./videoProcessing.service');

function services() {
  const db = getDb();
  const out = [];
  // 資料庫
  try {
    db.store.ping();
    out.push({ key: 'database', name: '資料庫', status: 'ok', detail: `SQLite 文件儲存（${db.store.file === ':memory:' ? '記憶體' : 'focusflow.db'}）` });
  } catch (err) {
    out.push({ key: 'database', name: '資料庫', status: 'down', detail: err.message });
  }
  // AI 問答：檢查向量契約一致性
  const ctr = embedding.contract();
  const total = db.segments.count();
  const mismatch = db.segments.count((s) => s.embeddingModel !== ctr.model || s.embeddingDims !== ctr.dims);
  const qaStatus = mismatch && mismatch === total ? 'down' : mismatch ? 'degraded' : (ctr.provider === 'local' ? 'local' : 'ok');
  out.push({
    key: 'qa', name: 'AI 問答', status: qaStatus,
    detail: `向量：${ctr.model}（${ctr.dims} 維）｜回答：${answerGen.providerName()}${mismatch ? `｜${mismatch}/${total} 個片段向量契約不一致，需重新向量化` : ''}`,
  });
  // LINE
  out.push({
    key: 'line', name: 'LINE Bot', status: config.line.accessToken ? 'ok' : 'local',
    detail: config.line.accessToken ? `Messaging API（${config.line.basicId}）` : '未設定 Access Token：回覆寫入本機 LINE 模擬器',
  });
  // STT Pipeline
  const q = processing.snapshot();
  const sttMethods = ['字幕檔'];
  if (config.pipeline.whisperCommand) sttMethods.push('Faster-Whisper（WHISPER_COMMAND）');
  if (config.ai.geminiApiKey && config.pipeline.geminiStt) sttMethods.push('Gemini 語音轉錄');
  out.push({
    key: 'stt', name: '語音轉文字 Pipeline',
    status: sttMethods.length > 1 ? 'ok' : 'local',
    detail: `可用來源：${sttMethods.join('、')}｜執行中 ${q.running.length}、排隊 ${q.waiting.length}（上限 ${q.concurrency}）`,
  });
  // YouTube
  const ym = youtube.mode();
  out.push({
    key: 'youtube', name: 'YouTube 自動上傳',
    status: ym === 'live' ? 'ok' : ym === 'mock' ? 'local' : ym === 'misconfigured' ? 'down' : 'disabled',
    detail: { live: 'YouTube Data API v3（unlisted）', mock: '本機模擬模式（不連外，影片由本機播放）', disabled: '未啟用', misconfigured: 'OAuth 憑證不完整' }[ym],
  });
  // SMTP
  const mm = mailer.mode();
  out.push({
    key: 'mail', name: '寄信服務', status: mm === 'smtp' ? 'ok' : mm === 'outbox' ? 'local' : 'disabled',
    detail: mm === 'smtp' ? `SMTP ${config.mail.host}` : mm === 'outbox' ? '未設定 SMTP：信件寫入開發信箱' : '未設定，忘記密碼功能不可用',
  });
  return out;
}

function health() {
  return {
    status: 'ok',
    time: new Date().toISOString(),
    qa: { embedding: embedding.contract(), answer: answerGen.providerName(), topK: config.qa.topK, faq: config.qa.faqEnabled },
    line: { configured: !!config.line.accessToken },
    shortScripts: config.features.shortScripts,
    youtubeUpload: youtube.mode(),
    pipeline: processing.snapshot(),
  };
}

module.exports = { services, health };
