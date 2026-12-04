'use strict';
/**
 * 站內通知（FR-18）：列表、未讀數、單筆/全部已讀、系統公告；
 * 影片處理完成與短影音退回時主動通知。dedupeKey 防止重送 webhook 造成重複通知。
 */
const { getDb, isValidId } = require('../db');
const { E } = require('../utils/errors');
const { logEvent } = require('./usageLog.service');

function notify(userId, { type, title, body = '', link = null, urgent = false, dedupeKey = null, meta = {} }) {
  const db = getDb();
  if (dedupeKey && db.notifications.findOne({ userId, dedupeKey })) return null;
  return db.notifications.insert({ userId, type, title, body, link, urgent: !!urgent, dedupeKey, meta, readAt: null });
}

function list(userId, { limit = 20, before = null } = {}) {
  const db = getDb();
  const lim = Math.min(Math.max(Number(limit) || 20, 1), 50);
  let items = db.notifications.find({ userId }, { sort: { createdAt: -1, _id: -1 } });
  if (before) items = items.filter((n) => n.createdAt < before);
  const page = items.slice(0, lim);
  return {
    items: page,
    unreadCount: db.notifications.count((n) => n.userId === userId && !n.readAt),
    hasMore: items.length > lim,
    nextBefore: page.length ? page[page.length - 1].createdAt : null,
  };
}

function markRead(userId, id) {
  if (!isValidId(id)) throw E.badRequest('INVALID_ID', '通知識別碼格式錯誤');
  const db = getDb();
  const n = db.notifications.findById(id);
  if (!n || n.userId !== userId) throw E.notFound('NOTIFICATION_NOT_FOUND', '找不到通知');
  return n.readAt ? n : db.notifications.update(id, { readAt: new Date().toISOString() });
}

function markAllRead(userId) {
  const now = new Date().toISOString();
  return getDb().notifications.updateMany((n) => n.userId === userId && !n.readAt, { readAt: now });
}

/** 系統公告：發給所有啟用中的學生，回傳實際送達人數 */
function broadcastAnnouncement(admin, { title, body, urgent }) {
  const t = String(title || '').trim();
  const b = String(body || '').trim();
  if (!t || !b) throw E.badRequest('ANNOUNCEMENT_INVALID', '公告標題與內容皆為必填');
  if (t.length > 80) throw E.badRequest('ANNOUNCEMENT_INVALID', '公告標題最多 80 字');
  if (b.length > 2000) throw E.badRequest('ANNOUNCEMENT_INVALID', '公告內容最多 2000 字');
  const db = getDb();
  const students = db.users.find((u) => u.role === 'student' && u.isActive);
  const batchKey = `announce:${Date.now()}`;
  db.store.transaction(() => {
    for (const s of students) {
      notify(s._id, { type: 'announcement', title: t, body: b, urgent: !!urgent, dedupeKey: `${batchKey}:${s._id}`, meta: { from: admin._id } });
    }
  });
  logEvent('announcement', { userId: admin._id, meta: { title: t, recipients: students.length, urgent: !!urgent } });
  return { delivered: students.length };
}

/** 影片處理完成：通知所有掛載此影片之課程的有效修課學生 */
function notifyVideoReady(video) {
  const db = getDb();
  const courses = db.courses.find((c) => (c.videoIds || []).includes(video._id) && c.status === 'published');
  let sent = 0;
  for (const course of courses) {
    const enrolls = db.enrollments.find({ courseId: course._id, status: 'active' });
    for (const en of enrolls) {
      const r = notify(en.studentId, {
        type: 'video_ready',
        title: `新影片可觀看：${video.title}`,
        body: `「${course.title}」新增的影片已完成 AI 索引，現在可以觀看並提問。`,
        link: `/student/courses/${course._id}?video=${video._id}`,
        dedupeKey: `video_ready:${video._id}:${course._id}:${en.studentId}`,
      });
      if (r) sent += 1;
    }
  }
  if (video.uploaderId) {
    notify(video.uploaderId, {
      type: 'video_processed',
      title: `影片處理完成：${video.title}`,
      body: `共建立 ${video.segmentCount || 0} 個可檢索片段。`,
      link: '/teacher/courses',
      dedupeKey: `video_processed:${video._id}:${video.processing?.attempts || 1}`,
    });
  }
  return sent;
}

function notifyVideoFailed(video) {
  if (!video.uploaderId) return;
  notify(video.uploaderId, {
    type: 'video_failed',
    title: `影片處理失敗：${video.title}`,
    body: video.processing?.error || '請查看失敗原因後重新處理。',
    link: '/teacher/courses',
    dedupeKey: `video_failed:${video._id}:${video.processing?.attempts || 0}`,
  });
}

module.exports = { notify, list, markRead, markAllRead, broadcastAnnouncement, notifyVideoReady, notifyVideoFailed };
