'use strict';
const config = require('./config');
const { getDb } = require('./db');
const { createApp } = require('./app');
const processing = require('./services/videoProcessing.service');
const { ensureBaseline } = require('./scripts/seedDemo');

const db = getDb();
if (!db.users.count() && process.env.FOCUSFLOW_NO_AUTO_SEED !== '1') {
  console.log('[seed] 資料庫為空，建立示範資料……');
  ensureBaseline({ log: console.log }).catch((err) => console.error('[seed] 失敗', err));
}

const app = createApp();
const server = app.listen(config.port, () => {
  process.env.FOCUSFLOW_ACTUAL_PORT = String(server.address().port);
  console.log(`[FocusFlow] API 已啟動：http://localhost:${server.address().port}  (env=${config.env})`);
  console.log(`[FocusFlow] 向量：${config.ai.useGeminiEmbedding ? 'Gemini' : '本機'}｜回答：${config.ai.useGeminiAnswer ? 'Gemini' : '本機模板'}｜YouTube：${config.youtube.mode}｜LINE：${config.line.accessToken ? 'live' : '模擬器'}`);
  processing.recoverOnBoot();
  require('./services/eval.service').recoverInterrupted();
  const lineApi = require('./services/lineApi.service');
  if (lineApi.isLive() && config.line.channelSecret === lineApi.DEV_SECRET) {
    console.warn('[FocusFlow] ⚠ 已設定 LINE_CHANNEL_ACCESS_TOKEN，但 LINE_CHANNEL_SECRET 還是預設值：LINE 送來的訊息會因簽章不符被拒絕');
  }
});
server.requestTimeout = 0; // 大檔上傳不逾時

function shutdown() {
  server.close(() => { db.store.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
