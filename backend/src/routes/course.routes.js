'use strict';
const express = require('express');
const { ah, ok, E } = require('../utils/errors');
const { authenticate, requireRole } = require('../middleware/auth.middleware');
const { csvUpload, wrap } = require('../middleware/upload.middleware');
const { getDb } = require('../db');
const courses = require('../services/course.service');
const enrollment = require('../services/enrollment.service');
const video = require('../services/video.service');
const faqCache = require('../services/faqCache.service');
const access = require('../services/courseAccess.service');
const qa = require('../services/qa.service');
const heatmap = require('../services/heatmap.service');
const summary = require('../services/summary.service');

const r = express.Router();
r.use('/courses', authenticate);
const manager = requireRole('teacher', 'admin');

r.get('/courses', ah(async (req, res) => ok(res, courses.list(req.user))));
r.post('/courses', manager, ah(async (req, res) => ok(res, courses.create(req.user, req.body || {}), 201)));
r.get('/courses/:courseId', ah(async (req, res) => ok(res, courses.get(req.user, req.params.courseId))));
r.patch('/courses/:courseId', manager, ah(async (req, res) => ok(res, courses.update(req.user, req.params.courseId, req.body || {}))));
r.delete('/courses/:courseId', manager, ah(async (req, res) => ok(res, await courses.remove(req.user, req.params.courseId))));

// 修課名單
r.get('/courses/:courseId/enrollments', manager, ah(async (req, res) => ok(res, enrollment.listRoster(req.user, req.params.courseId))));
r.post('/courses/:courseId/enrollments', manager, ah(async (req, res) => ok(res, enrollment.assign(req.user, req.params.courseId, (req.body || {}).email), 201)));
r.delete('/courses/:courseId/enrollments/:enrollmentId', manager, ah(async (req, res) => ok(res, enrollment.revoke(req.user, req.params.courseId, req.params.enrollmentId))));
r.post('/courses/:courseId/enrollments/import', manager, wrap(csvUpload.single('file'), { tooLargeMsg: '名單檔案過大' }), ah(async (req, res) => {
  const csvText = req.file ? req.file.buffer.toString('utf8') : (req.body || {}).csvText;
  ok(res, enrollment.importRoster(req.user, req.params.courseId, { csvText, rows: (req.body || {}).rows }));
}));

// 影片（管理檢視）與學生觀看紀錄
r.get('/courses/:courseId/videos', manager, ah(async (req, res) => ok(res, video.listCourseVideos(req.user, req.params.courseId))));
r.get('/courses/:courseId/mountable-videos', manager, ah(async (req, res) => {
  const course = access.assertCanManageCourse(req.user, req.params.courseId);
  const db = getDb();
  const mine = db.courses.find((c) => c._id !== course._id && (req.user.role === 'admin' || c.teacherId === req.user._id));
  const seen = new Set(course.videoIds || []);
  const items = [];
  for (const c of mine) {
    for (const id of c.videoIds || []) {
      if (seen.has(id)) continue;
      const v = db.videos.findById(id);
      if (!v || v.courseId !== c._id) continue;
      seen.add(id);
      items.push({ _id: v._id, title: v.title, courseTitle: c.title, status: v.processing?.status, segmentCount: v.segmentCount || 0 });
    }
  }
  ok(res, items);
}));
r.delete('/courses/:courseId/videos/:videoId/mount', manager, ah(async (req, res) => ok(res, video.unmount(req.user, req.params.videoId, req.params.courseId))));
r.post('/courses/:courseId/videos/:videoId/open', ah(async (req, res) => ok(res, courses.recordOpen(req.user, req.params.courseId, req.params.videoId))));
r.post('/courses/:courseId/videos/:videoId/complete', ah(async (req, res) => ok(res, courses.recordComplete(req.user, req.params.courseId, req.params.videoId, req.body || {}))));
r.get('/courses/:courseId/videos/:videoId/transcript', ah(async (req, res) => ok(res, courses.transcript(req.user, req.params.courseId, req.params.videoId))));
r.get('/courses/:courseId/videos/:videoId/heatmap', ah(async (req, res) => ok(res, heatmap.heatmapFor(req.user, req.params.courseId, req.params.videoId))));
r.get('/courses/:courseId/videos/:videoId/summary', ah(async (req, res) => ok(res, await summary.summaryFor(req.user, req.params.courseId, req.params.videoId))));

// FAQ 快取
r.get('/courses/:courseId/faqs', manager, ah(async (req, res) => {
  access.assertCanManageCourse(req.user, req.params.courseId);
  ok(res, faqCache.list(req.params.courseId));
}));
r.delete('/courses/:courseId/faqs', manager, ah(async (req, res) => {
  access.assertCanManageCourse(req.user, req.params.courseId);
  ok(res, { cleared: faqCache.invalidateCourse(req.params.courseId) });
}));

// 課程提問紀錄（教師據以調整教材）
r.get('/courses/:courseId/questions', manager, ah(async (req, res) => {
  access.assertCanManageCourse(req.user, req.params.courseId);
  const db = getDb();
  const status = req.query.status ? String(req.query.status) : null;
  const items = db.questions.find((q) => q.courseId === req.params.courseId && q.askerRole === 'student' && (!status || q.status === status), { sort: { createdAt: -1 }, limit: 100 })
    .map((q) => ({
      _id: q._id, question: q.question, status: q.status, channel: q.channel, faqHit: !!q.faqHit, createdAt: q.createdAt,
      studentName: db.users.findById(q.userId)?.name || '（已刪除）', sources: qa.presentSources(q.sources).map((s) => ({ videoTitle: s.videoTitle, startSec: s.startSec, endSec: s.endSec })),
    }));
  ok(res, items);
}));

// 學生的課程內最近提問
r.get('/courses/:courseId/my-questions', ah(async (req, res) => {
  access.assertCanReadCourse(req.user, req.params.courseId);
  ok(res, qa.myRecentQuestions(req.user, { courseId: req.params.courseId, limit: 20 }));
}));

r.param('courseId', (req, _res, next, id) => (typeof id === 'string' && id.length <= 64 ? next() : next(E.badRequest('INVALID_ID', '識別碼格式錯誤'))));

module.exports = r;
