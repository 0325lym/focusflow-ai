'use strict';
/**
 * 課程服務（FR-05、FR-12）：建立、查詢、更新、刪除（連帶刪除影片、片段、修課、FAQ、對話，
 * YouTube 轉私人、短影音成品封存，失敗時 best-effort 還原），以及觀看開啟/完成紀錄。
 */
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { getDb, isValidId } = require('../db');
const { E } = require('../utils/errors');
const { charLength } = require('../utils/text');
const access = require('./courseAccess.service');
const { progressOf, clearLineScopeForCourse } = require('./enrollment.service');
const { presentVideo } = require('./video.service');
const faqCache = require('./faqCache.service');
const youtube = require('./youtubeUpload.service');
const { logEvent } = require('./usageLog.service');

const STATUSES = ['draft', 'published', 'archived'];

function validateFields({ title, description, status }, partial = false) {
  const out = {};
  if (title !== undefined || !partial) {
    const t = String(title || '').trim();
    if (!t) throw E.badRequest('COURSE_TITLE_REQUIRED', '請輸入課程名稱');
    if (charLength(t) > 80) throw E.badRequest('COURSE_TITLE_TOO_LONG', '課程名稱最多 80 字');
    out.title = t;
  }
  if (description !== undefined) {
    const d = String(description || '').trim();
    if (charLength(d) > 1000) throw E.badRequest('COURSE_DESCRIPTION_TOO_LONG', '課程說明最多 1000 字');
    out.description = d;
  }
  if (status !== undefined || !partial) {
    const s = status === undefined ? 'draft' : status;
    if (!STATUSES.includes(s)) throw E.badRequest('COURSE_STATUS_INVALID', '課程狀態須為 draft、published 或 archived');
    out.status = s;
  }
  return out;
}

function summarize(course, viewer) {
  const db = getDb();
  const videos = access.courseVideos(course);
  const teacher = db.users.findById(course.teacherId);
  const base = {
    _id: course._id,
    title: course.title,
    description: course.description || '',
    status: course.status,
    teacherId: course.teacherId,
    teacherName: teacher ? teacher.name : '（未指定）',
    videoCount: videos.length,
    completedVideoCount: videos.filter((v) => v.processing?.status === 'completed').length,
    createdAt: course.createdAt,
    updatedAt: course.updatedAt,
  };
  if (viewer && viewer.role !== 'student') {
    base.studentCount = db.enrollments.count({ courseId: course._id, status: 'active' });
    base.segmentCount = videos.reduce((n, v) => n + (v.segmentCount || 0), 0);
    base.questionCount = db.questions.count({ courseId: course._id });
    base.faqCount = db.faqs.count({ courseId: course._id });
  }
  return base;
}

function create(user, body) {
  const fields = validateFields(body);
  let teacherId = user._id;
  if (user.role === 'admin') {
    if (!body.teacherId || !isValidId(body.teacherId)) throw E.badRequest('TEACHER_REQUIRED', '請指定授課教師');
    const t = getDb().users.findById(body.teacherId);
    if (!t || t.role !== 'teacher') throw E.badRequest('TEACHER_INVALID', '授課教師必須是教師帳號');
    teacherId = t._id;
  }
  const c = getDb().courses.insert({ ...fields, description: fields.description || '', teacherId, videoIds: [] });
  return summarize(c, user);
}

function list(user) {
  const db = getDb();
  if (user.role === 'student') {
    return access.listReadableCoursesForStudent(user._id).map(({ course, enrollment }) => ({
      ...summarize(course, user),
      progress: progressOf(enrollment, course),
      watchedCount: (enrollment.watchedVideoIds || []).length,
    }));
  }
  const courses = user.role === 'admin' ? db.courses.find(null, { sort: { createdAt: -1 } }) : db.courses.find({ teacherId: user._id }, { sort: { createdAt: -1 } });
  return courses.map((c) => summarize(c, user));
}

function get(user, courseId) {
  const course = access.assertCanReadCourse(user, courseId);
  const out = summarize(course, user);
  const vids = access.courseVideos(course, { onlyCompleted: user.role === 'student' });
  out.suggestions = faqCache.popular(courseId);
  if (user.role === 'student') {
    const en = access.activeEnrollment(user._id, courseId);
    out.progress = progressOf(en, course);
    out.videos = vids.map((v) => ({
      _id: v._id, title: v.title, durationSec: v.durationSec, playback: presentVideo(v, course).playback,
      watched: (en.watchedVideoIds || []).includes(v._id), segmentCount: v.segmentCount || 0,
    }));
  } else {
    out.videos = vids.map((v) => presentVideo(v, course));
  }
  return out;
}

function update(user, courseId, body) {
  const course = access.assertCanManageCourse(user, courseId);
  const fields = validateFields(body, true);
  if (body.teacherId !== undefined && body.teacherId !== course.teacherId) {
    if (user.role !== 'admin') throw E.forbidden('COURSE_TEACHER_CHANGE_FORBIDDEN', '只有管理員可以變更授課教師');
    if (!isValidId(body.teacherId)) throw E.badRequest('TEACHER_INVALID', '授課教師識別碼格式錯誤');
    const t = getDb().users.findById(body.teacherId);
    if (!t || t.role !== 'teacher') throw E.badRequest('TEACHER_INVALID', '授課教師必須是教師帳號');
    fields.teacherId = t._id;
  }
  const updated = getDb().courses.update(courseId, fields);
  // 課程不再發布時，清除學生 LINE 上的此課程範圍
  if (fields.status && fields.status !== 'published') {
    for (const en of getDb().enrollments.find({ courseId, status: 'active' })) clearLineScopeForCourse(en.studentId, courseId);
  }
  return summarize(updated, user);
}

/** 刪除課程：底下影片（屬於此課程者）、片段、修課紀錄、FAQ、對話、LINE 選課一併移除；無法復原 */
async function remove(user, courseId) {
  const course = access.assertCanManageCourse(user, courseId);
  const db = getDb();
  const ownedVideos = (course.videoIds || []).map((id) => db.videos.findById(id)).filter((v) => v && v.courseId === courseId);
  if (ownedVideos.some((v) => v.processing?.status === 'processing')) throw E.conflict('COURSE_HAS_PROCESSING_VIDEO', '課程有影片正在處理，請待處理結束後再刪除');
  // 短影音成品先封存並記錄封存前狀態，課程刪除失敗時還原
  const assets = db.shortAssets.find((a) => a.courseId === courseId && a.status !== 'archived');
  const now = new Date().toISOString();
  for (const a of assets) db.shortAssets.update(a._id, { statusBeforeArchive: a.status, status: 'archived', archivedAt: now, archivedBy: user._id, archiveReason: 'course_deleted' });
  try {
    // 此課程與其他掛載了此課程影片的課程，FAQ 快取都需失效
    const ownedIds = ownedVideos.map((v) => v._id);
    const affected = db.courses.find((c) => c._id === courseId || (c.videoIds || []).some((id) => ownedIds.includes(id)));
    faqCache.invalidateCourses(affected.map((c) => c._id));
    const enrolled = db.enrollments.find({ courseId });
    db.store.transaction(() => {
      for (const v of ownedVideos) {
        for (const c of db.courses.find((x) => (x.videoIds || []).includes(v._id))) {
          db.courses.update(c._id, (d) => { d.videoIds = d.videoIds.filter((id) => id !== v._id); });
        }
        db.segments.deleteMany({ videoId: v._id });
        db.videos.delete(v._id);
      }
      db.enrollments.deleteMany({ courseId });
      const convIds = db.conversations.find({ courseId }).map((c) => c._id);
      db.messages.deleteMany((m) => convIds.includes(m.conversationId));
      db.conversations.deleteMany({ courseId });
      db.questions.deleteMany({ courseId });
      db.shortScripts.updateMany({ courseId }, { courseDeleted: true });
      db.courses.delete(courseId);
    });
    for (const en of enrolled) clearLineScopeForCourse(en.studentId, courseId);
    for (const v of ownedVideos) {
      if (v.youtubeUpload?.youtubeVideoId) await youtube.setPrivacy(v.youtubeUpload.youtubeVideoId, 'private');
      for (const rel of [v.source?.filePath, v.transcript ? `transcripts/${v.transcript.fileName}` : null]) {
        if (rel) fs.promises.unlink(path.join(config.uploadDir, rel)).catch(() => {});
      }
    }
    for (const a of assets) if (a.youtubeVideoId) await youtube.setPrivacy(a.youtubeVideoId, 'private');
    return { deleted: true, videos: ownedVideos.length, archivedShorts: assets.length };
  } catch (err) {
    for (const a of assets) {
      try { db.shortAssets.update(a._id, { status: a.status, statusBeforeArchive: null, archivedAt: null, archivedBy: null, archiveReason: null }); } catch { /* best-effort */ }
    }
    throw err;
  }
}

/** FR-12：學生開啟影片紀錄 */
function recordOpen(user, courseId, videoId) {
  const course = access.assertCanReadCourse(user, courseId);
  if (!isValidId(videoId) || !(course.videoIds || []).includes(videoId)) throw E.forbidden('VIDEO_NOT_IN_COURSE', '影片不屬於此課程');
  if (user.role !== 'student') return { recorded: false };
  const db = getDb();
  const en = access.activeEnrollment(user._id, courseId);
  db.enrollments.update(en._id, (d) => { d.openedVideoIds = [...new Set([...(d.openedVideoIds || []), videoId])]; d.lastOpenedAt = new Date().toISOString(); });
  logEvent('video_open', { userId: user._id, courseId, meta: { videoId } });
  return { recorded: true };
}

/** FR-12：觀看達 80% 時記錄完成並更新進度，同一影片只計一次 */
function recordComplete(user, courseId, videoId, { watchedSec, durationSec } = {}) {
  const course = access.assertCanReadCourse(user, courseId);
  if (!isValidId(videoId) || !(course.videoIds || []).includes(videoId)) throw E.forbidden('VIDEO_NOT_IN_COURSE', '影片不屬於此課程');
  if (user.role !== 'student') return { recorded: false };
  const db = getDb();
  const v = db.videos.findById(videoId);
  const dur = Number(durationSec) || v?.durationSec || 0;
  const w = Number(watchedSec) || 0;
  if (!dur || w < dur * 0.8) throw E.badRequest('WATCH_THRESHOLD_NOT_MET', '觀看未達影片長度 80%');
  const en = access.activeEnrollment(user._id, courseId);
  if ((en.watchedVideoIds || []).includes(videoId)) return { recorded: false, alreadyCompleted: true, progress: progressOf(en, course) };
  const updated = db.enrollments.update(en._id, (d) => { d.watchedVideoIds = [...new Set([...(d.watchedVideoIds || []), videoId])]; });
  const progress = progressOf(updated, course);
  db.enrollments.update(en._id, { progress });
  if (v && !v.durationSec && Number(durationSec) > 0) db.videos.update(videoId, { durationSec: Math.round(Number(durationSec)) });
  logEvent('video_complete', { userId: user._id, courseId, meta: { videoId } });
  return { recorded: true, progress };
}

/** 影片逐字稿（課程頁顯示與逐字稿播放器使用） */
function transcript(user, courseId, videoId) {
  const course = access.assertCanReadCourse(user, courseId);
  if (!isValidId(videoId) || !(course.videoIds || []).includes(videoId)) throw E.forbidden('VIDEO_NOT_IN_COURSE', '影片不屬於此課程');
  return getDb().segments.find({ videoId }, { sort: { order: 1 } }).map((s) => ({ _id: s._id, startSec: s.startSec, endSec: s.endSec, text: s.text }));
}

module.exports = { create, list, get, update, remove, recordOpen, recordComplete, transcript, summarize, STATUSES };
