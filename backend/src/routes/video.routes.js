'use strict';
const express = require('express');
const { ah, ok, E } = require('../utils/errors');
const { authenticate, requireRole } = require('../middleware/auth.middleware');
const { videoUpload, wrap, cleanupFiles } = require('../middleware/upload.middleware');
const { requireProcessingSecret } = require('../middleware/common.middleware');
const { localOnly } = require('../middleware/publicMode.middleware');
const config = require('../config');
const video = require('../services/video.service');
const processing = require('../services/videoProcessing.service');

const r = express.Router();
const manager = [authenticate, requireRole('teacher', 'admin')];

const batchUpload = wrap(videoUpload.fields([{ name: 'videos', maxCount: config.upload.maxBatch }, { name: 'transcripts', maxCount: config.upload.maxBatch }]), {
  tooLargeMsg: `單一檔案不可超過 ${config.upload.maxVideoMb} MB`,
  tooManyMsg: `一次最多上傳 ${config.upload.maxBatch} 支影片`,
});

r.post('/videos/batches', ...manager, batchUpload, ah(async (req, res) => {
  try {
    const result = await video.createBatch(req.user, (req.body || {}).courseId, {
      videoFiles: req.files?.videos || [], transcriptFiles: req.files?.transcripts || [], title: (req.body || {}).title,
    });
    ok(res, result, 201);
  } catch (err) {
    cleanupFiles(req);
    throw err;
  }
}));
r.get('/videos/batches', ...manager, ah(async (req, res) => ok(res, video.listMyBatches(req.user, Number(req.query.limit) || 5))));
r.get('/videos/batches/:batchId', ...manager, ah(async (req, res) => ok(res, video.getBatch(req.user, req.params.batchId))));
r.post('/videos/batches/:batchId/items/:videoId/retry', ...manager, ah(async (req, res) => {
  const batch = video.getBatch(req.user, req.params.batchId);
  if (!batch.items.some((it) => it.videoId === req.params.videoId)) throw E.notFound('VIDEO_BATCH_ITEM_NOT_FOUND', '此影片不在批次中');
  video.retry(req.user, req.params.videoId);
  ok(res, video.getBatch(req.user, req.params.batchId));
}));

const ytUpload = wrap(videoUpload.single('transcript'));
r.post('/videos/youtube', ...manager, ytUpload, ah(async (req, res) => {
  try {
    const b = req.body || {};
    ok(res, await video.createFromYoutube(req.user, b.courseId, { url: b.url, title: b.title, transcriptText: b.transcriptText, transcriptFile: req.file }), 201);
  } catch (err) {
    cleanupFiles(req);
    throw err;
  }
}));

r.get('/videos/:videoId', ...manager, ah(async (req, res) => ok(res, video.getVideoStatus(req.user, req.params.videoId))));
r.post('/videos/:videoId/retry', ...manager, ah(async (req, res) => ok(res, video.retry(req.user, req.params.videoId))));
r.post('/videos/:videoId/transcript', ...manager, ytUpload, ah(async (req, res) => {
  try {
    ok(res, video.attachTranscript(req.user, req.params.videoId, { file: req.file, text: (req.body || {}).text }));
  } catch (err) {
    cleanupFiles(req);
    throw err;
  }
}));
r.post('/videos/:videoId/youtube/retry', ...manager, ah(async (req, res) => ok(res, video.retryYoutube(req.user, req.params.videoId))));
r.post('/videos/:videoId/mount', ...manager, ah(async (req, res) => ok(res, video.mount(req.user, req.params.videoId, (req.body || {}).courseId))));
r.delete('/videos/:videoId', ...manager, ah(async (req, res) => ok(res, await video.deleteVideo(req.user, req.params.videoId))));

// ---- Pipeline 內部處理 Webhook（共享密鑰，不使用 JWT；不列入對外 API 文件） ----
const internal = express.Router({ mergeParams: true });
internal.use(localOnly, requireProcessingSecret);
internal.get('/job', ah(async (req, res) => ok(res, video.jobInfo(req.params.videoId))));
internal.post('/processing/start', ah(async (req, res) => ok(res, { status: processing.start(req.params.videoId).processing.status })));
internal.post('/processing/stage', ah(async (req, res) => ok(res, { stage: processing.setStage(req.params.videoId, String((req.body || {}).stage || '')).processing.stage })));
internal.post('/segments', ah(async (req, res) => ok(res, { segmentCount: processing.publishSegments(req.params.videoId, req.body || {}).segmentCount })));
internal.post('/processing/complete', ah(async (req, res) => ok(res, { status: processing.complete(req.params.videoId, req.body || {}).processing.status })));
internal.post('/processing/fail', ah(async (req, res) => ok(res, { status: processing.fail(req.params.videoId, req.body || {}).processing.status })));
r.use('/internal/videos/:videoId', internal);

module.exports = r;
