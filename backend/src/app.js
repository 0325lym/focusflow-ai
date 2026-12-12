'use strict';
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const config = require('./config');
const api = require('./routes');
const { securityHeaders, notFoundApi, errorHandler } = require('./middleware/common.middleware');
const { publicMode } = require('./middleware/publicMode.middleware');
const { dirs } = require('./middleware/upload.middleware');
const systemStatus = require('./services/systemStatus.service');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(securityHeaders);
  app.use(publicMode);
  app.use(cors({
    origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin)),
    credentials: false,
  }));
  // 保留原始 body 供 LINE 簽章驗證；Pipeline 發布片段的請求較大
  app.use('/api/v1/internal', express.json({ limit: '60mb' }));
  app.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use(express.urlencoded({ extended: false, limit: '2mb' }));

  app.get('/health', (_req, res) => res.json({ success: true, data: systemStatus.health() }));
  app.use('/api/v1', api);
  app.use('/api', notFoundApi);

  // 本機上傳影片的播放檔（手冊：/uploads 靜態網址，直接連結存取）
  app.use('/uploads/videos', express.static(dirs.videos, { fallthrough: false, maxAge: '1h' }));
  app.use('/uploads/shorts', express.static(dirs.shorts, { fallthrough: false, maxAge: '1h' }));
  // 示範課程的動畫影片（隨程式碼提供）
  app.use('/demo-media', express.static(config.demoMediaDir, { fallthrough: false, maxAge: '1d' }));

  // 前端 SPA（已建置時由後端直接提供）
  if (fs.existsSync(path.join(config.frontendDist, 'index.html'))) {
    app.use(express.static(config.frontendDist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/|uploads\/|demo-media\/|health$).*/, (_req, res) => res.sendFile(path.join(config.frontendDist, 'index.html')));
  } else {
    app.get('/', (_req, res) => res.type('text/plain').send('FocusFlow API 運作中。前端尚未建置：請在 frontend 執行 npm run build，或以 npm run dev 啟動 Vite。'));
  }

  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
