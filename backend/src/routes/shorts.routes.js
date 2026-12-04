'use strict';
/** 短影音腳本（short-script.routes，功能旗標關閉時整組 404）與成品審核（shorts.routes） */
const express = require('express');
const config = require('../config');
const { ah, ok, E } = require('../utils/errors');
const { authenticate, requireRole } = require('../middleware/auth.middleware');
const { videoUpload, wrap, cleanupFiles } = require('../middleware/upload.middleware');
const scripts = require('../services/shortScript.service');
const assets = require('../services/shortAsset.service');

const r = express.Router();
const featureGate = (_req, _res, next) => (config.features.shortScripts ? next() : next(E.notFound('ROUTE_NOT_FOUND', '找不到 API')));
r.use(['/short-scripts', '/shorts'], featureGate, authenticate, requireRole('teacher', 'admin'));

r.get('/short-scripts', ah(async (req, res) => ok(res, scripts.list(req.user, String(req.query.courseId || '')))));
r.get('/short-scripts/candidates', ah(async (req, res) => ok(res, scripts.candidates(req.user, String(req.query.courseId || '')))));
r.post('/short-scripts', ah(async (req, res) => ok(res, await scripts.create(req.user, (req.body || {}).courseId, { topicKey: (req.body || {}).topicKey || null }), 201)));
r.get('/short-scripts/:id', ah(async (req, res) => ok(res, scripts.detail(req.user, req.params.id))));
r.post('/short-scripts/:id/generate', ah(async (req, res) => ok(res, await scripts.generate(req.user, req.params.id))));
r.post('/short-scripts/:id/request-changes', ah(async (req, res) => ok(res, scripts.requestChanges(req.user, req.params.id, req.body || {}))));
r.post('/short-scripts/:id/regenerate', ah(async (req, res) => ok(res, await scripts.regenerate(req.user, req.params.id))));
r.post('/short-scripts/:id/dismiss', ah(async (req, res) => ok(res, scripts.dismiss(req.user, req.params.id, req.body || {}))));
r.patch('/short-scripts/:id/metaphor', ah(async (req, res) => ok(res, scripts.selectMetaphor(req.user, req.params.id, req.body || {}))));
r.get('/short-scripts/:id/assets', ah(async (req, res) => ok(res, assets.listForScript(req.user, req.params.id))));
r.post('/short-scripts/:id/asset', wrap(videoUpload.single('file'), { tooLargeMsg: `成品不可超過 ${config.upload.maxVideoMb} MB` }), ah(async (req, res) => {
  try {
    ok(res, await assets.uploadAsset(req.user, req.params.id, { file: req.file, ...(req.body || {}) }), 201);
  } catch (err) {
    cleanupFiles(req);
    throw err;
  }
}));
r.post('/short-scripts/:id/asset/retry-upload', ah(async (req, res) => ok(res, assets.retryUpload(req.user, req.params.id))));

r.get('/shorts/review', ah(async (req, res) => ok(res, assets.reviewList(req.user, { status: String(req.query.status || 'pending') }))));
r.get('/shorts/reasons', (_req, res) => ok(res, assets.REASON_CODES));
r.get('/shorts/:id', ah(async (req, res) => ok(res, assets.getOne(req.user, req.params.id))));
r.post('/shorts/:id/review', ah(async (req, res) => ok(res, await assets.review(req.user, req.params.id, req.body || {}))));
r.post('/shorts/:id/publish', ah(async (req, res) => ok(res, assets.publish(req.user, req.params.id))));

module.exports = r;
