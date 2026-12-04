'use strict';
/** 通知、統計、學生短影音牆、問題回報 */
const express = require('express');
const { ah, ok } = require('../utils/errors');
const { authenticate, requireRole } = require('../middleware/auth.middleware');
const { feedbackUpload, wrap } = require('../middleware/upload.middleware');
const notifications = require('../services/notification.service');
const stats = require('../services/stats.service');
const shortAsset = require('../services/shortAsset.service');
const feedback = require('../services/feedback.service');

const r = express.Router();

// 站內通知
r.get('/notifications', authenticate, ah(async (req, res) => ok(res, notifications.list(req.user._id, { limit: req.query.limit, before: req.query.before ? String(req.query.before) : null }))));
r.patch('/notifications/:id/read', authenticate, ah(async (req, res) => ok(res, notifications.markRead(req.user._id, req.params.id))));
r.post('/notifications/read-all', authenticate, ah(async (req, res) => ok(res, { updated: notifications.markAllRead(req.user._id) })));
r.post('/notifications/announcements', authenticate, requireRole('admin'), ah(async (req, res) => ok(res, notifications.broadcastAnnouncement(req.user, req.body || {}), 201)));

// 儀表板統計
r.get('/stats/student', authenticate, requireRole('student'), ah(async (req, res) => ok(res, stats.studentDashboard(req.user))));
r.get('/stats/teacher', authenticate, requireRole('teacher', 'admin'), ah(async (req, res) => ok(res, stats.teacherDashboard(req.user))));

// 學生短影音牆（僅限學生）
r.get('/youtube/shorts', authenticate, requireRole('student'), ah(async (req, res) => ok(res, shortAsset.listStudentShorts(req.user, { cursor: req.query.cursor, limit: req.query.limit }))));
r.post('/youtube/shorts/:id/view', authenticate, requireRole('student'), ah(async (req, res) => ok(res, shortAsset.recordView(req.user, req.params.id))));

// 問題回報
r.post('/feedback', authenticate, wrap(feedbackUpload.array('screenshots', 3), { tooLargeMsg: '單張截圖不可超過 10 MiB', tooManyMsg: '截圖最多 3 張' }), ah(async (req, res) => ok(res, feedback.create(req.user, req.body || {}, req.files || []), 201)));
r.get('/feedback/mine', authenticate, ah(async (req, res) => ok(res, feedback.mine(req.user))));
r.get('/feedback/attachments/:id', authenticate, ah(async (req, res) => {
  const a = feedback.readAttachment(req.user, req.params.id);
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(a.buffer);
}));
r.get('/feedback/options', authenticate, (_req, res) => ok(res, { categories: feedback.CATEGORIES, severities: feedback.SEVERITIES, statuses: feedback.STATUSES }));

module.exports = r;
