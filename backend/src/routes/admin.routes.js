'use strict';
/** 管理員：整個 router 先驗管理員角色 */
const express = require('express');
const { ah, ok } = require('../utils/errors');
const { authenticate, requireRole } = require('../middleware/auth.middleware');
const admin = require('../services/admin.service');
const feedback = require('../services/feedback.service');
const systemStatus = require('../services/systemStatus.service');
const evaluation = require('../services/eval.service');
const lineApi = require('../services/lineApi.service');

const r = express.Router();
r.use('/admin', authenticate, requireRole('admin'));

r.get('/admin/overview', ah(async (_req, res) => ok(res, admin.overview())));
r.get('/admin/users', ah(async (req, res) => ok(res, admin.listUsers({ q: req.query.q, role: req.query.role }))));
r.post('/admin/users', ah(async (req, res) => ok(res, admin.createUser(req.user, req.body || {}), 201)));
r.patch('/admin/users/:id', ah(async (req, res) => ok(res, admin.updateUser(req.user, req.params.id, req.body || {}))));
r.get('/admin/videos', ah(async (req, res) => ok(res, admin.listVideos({ q: req.query.q, status: req.query.status }))));
r.get('/admin/events', ah(async (req, res) => ok(res, admin.events({ limit: req.query.limit, before: req.query.before ? String(req.query.before) : null, type: req.query.type || null }))));
r.get('/admin/stats', ah(async (_req, res) => ok(res, admin.monthlyStats())));
r.get('/admin/system-status', ah(async (_req, res) => ok(res, systemStatus.services())));
r.get('/admin/feedback', ah(async (req, res) => ok(res, feedback.list({ category: req.query.category, severity: req.query.severity, status: req.query.status }))));
r.patch('/admin/feedback/:id', ah(async (req, res) => ok(res, feedback.update(req.user, req.params.id, req.body || {}))));
r.post('/admin/reembed', ah(async (_req, res) => ok(res, await admin.reembedAll())));

// 一鍵評測（固定題庫，結果可重現）
r.get('/admin/eval/runs', ah(async (_req, res) => ok(res, { runs: evaluation.listRuns() })));
r.post('/admin/eval/runs', ah(async (req, res) => ok(res, { run: evaluation.startRun(req.user, { judge: req.body?.judge !== false }) }, 201)));
// 真的 LINE Bot：連線檢查、設定 Webhook
r.get('/admin/line/check', ah(async (_req, res) => ok(res, await lineApi.check())));
r.post('/admin/line/webhook', ah(async (req, res) => ok(res, await lineApi.setWebhook((req.body || {}).endpoint))));
r.get('/admin/eval/runs/:id', ah(async (req, res) => ok(res, { run: evaluation.getRun(req.params.id) })));

module.exports = r;
