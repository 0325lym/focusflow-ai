'use strict';
const express = require('express');
const { localOnly } = require('../middleware/publicMode.middleware');
const { ah, ok } = require('../utils/errors');
const { authenticate, requireRole } = require('../middleware/auth.middleware');
const { verifyLineSignature } = require('../middleware/common.middleware');
const line = require('../services/line.service');

const r = express.Router();

// LINE 平台 Webhook：GET 供驗證、POST 事件（先驗簽，立即回 200，事件於背景處理）
r.get('/line/webhook', (_req, res) => res.status(200).json({ success: true, data: { ok: true } }));
r.post('/line/webhook', localOnly, verifyLineSignature, (req, res) => {
  res.status(200).json({ success: true, data: { received: (req.body?.events || []).length } });
  line.handleWebhook(req.body).catch((err) => console.warn('[line] webhook 處理失敗', err.message));
});

r.post('/line/bind-token', authenticate, requireRole('student'), ah(async (req, res) => ok(res, line.issueBindToken(req.user, (req.body || {}).courseId || null))));
r.get('/line/status', authenticate, requireRole('student'), ah(async (req, res) => ok(res, line.status(req.user))));
r.delete('/line/bind', authenticate, requireRole('student'), ah(async (req, res) => ok(res, line.unbind(req.user))));

module.exports = r;
