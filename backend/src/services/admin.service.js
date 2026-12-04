'use strict';
/**
 * 管理員維運（UC-09）：總覽統計、使用者管理（姓名、角色、啟用、每日提問上限、建立帳號）、
 * 全站影片清單、事件紀錄與本月統計、重新向量化（向量契約不一致時）。
 */
const config = require('../config');
const { getDb, isValidId } = require('../db');
const { E } = require('../utils/errors');
const { isValidEmail, normEmail, charLength } = require('../utils/text');
const { taipeiMonthStart } = require('../utils/time');
const auth = require('./auth.service');
const systemStatus = require('./systemStatus.service');
const embedding = require('./embedding.service');
const faqCache = require('./faqCache.service');
const { presentVideo } = require('./video.service');

const EVENT_LABELS = {
  login: '登入', register: '註冊', ask: '提問', video_open: '開啟影片', video_complete: '完成觀看', short_view: '觀看短片',
  line_bind: 'LINE 綁定', line_unbind: 'LINE 解除綁定', password_reset: '重設密碼', announcement: '系統公告', qa_scope_empty: '問答範圍無片段',
};

function overview() {
  const db = getDb();
  const users = db.users.find();
  const byRole = { student: 0, teacher: 0, admin: 0 };
  for (const u of users) byRole[u.role] = (byRole[u.role] || 0) + 1;
  const students = users.filter((u) => u.role === 'student');
  const lineBound = students.filter((u) => u.lineUserId).length;
  return {
    cards: {
      users: users.length,
      byRole,
      videos: db.videos.count(),
      segments: db.segments.count(),
      questions: db.questions.count((q) => q.status !== 'failed'),
      courses: db.courses.count(),
    },
    distribution: {
      byRole,
      lineBindRate: students.length ? Math.round((lineBound / students.length) * 100) : 0,
      lineBound,
      activeUsers: users.filter((u) => u.isActive).length,
    },
    services: systemStatus.services(),
    recentEvents: events({ limit: 8 }).items,
    feedbackOpen: db.feedbacks.count({ status: 'open' }),
  };
}

function listUsers({ q, role } = {}) {
  const db = getDb();
  const kw = String(q || '').trim().toLowerCase();
  return db.users.find((u) => (!role || u.role === role) && (!kw || u.name.toLowerCase().includes(kw) || u.email.includes(kw)), { sort: { createdAt: -1 } })
    .map((u) => ({
      ...auth.publicUser(u),
      enrollmentCount: db.enrollments.count({ studentId: u._id, status: 'active' }),
      courseCount: u.role === 'teacher' ? db.courses.count({ teacherId: u._id }) : null,
      questionCount: db.questions.count({ userId: u._id }),
      lastLoginAt: u.lastLoginAt || null,
    }));
}

function createUser(admin, { name, email, role, password }) {
  if (!auth.ROLES.includes(role)) throw E.badRequest('ROLE_INVALID', '身分須為學生、教師或管理員');
  const n = String(name || '').trim();
  if (!n || charLength(n) > 50) throw E.badRequest('NAME_INVALID', '姓名為必填且最多 50 字');
  const em = normEmail(email);
  if (!isValidEmail(em)) throw E.badRequest('EMAIL_INVALID', 'Email 格式錯誤');
  auth.validatePassword(password);
  const db = getDb();
  if (db.users.findOne({ email: em })) throw E.conflict('EMAIL_TAKEN', '此 Email 已被使用');
  const u = db.users.insert({
    name: n, email: em, passwordHash: auth.hashPassword(password), role, isActive: true, lineUserId: null,
    lineConversationState: 'idle', activeCourseId: null, lineHistory: [], hasAvatar: false, dailyAskLimit: null,
    tokenVersion: 0, mustChangePassword: true, createdBy: admin._id,
  });
  return auth.publicUser(u);
}

/** 更新使用者：姓名、角色、啟用狀態、每日提問上限（null=跟隨全站預設、-1=不限、n=自訂） */
function updateUser(admin, userId, { name, role, isActive, dailyAskLimit }) {
  if (!isValidId(userId)) throw E.badRequest('INVALID_ID', '使用者識別碼格式錯誤');
  const db = getDb();
  const u = db.users.findById(userId);
  if (!u) throw E.notFound('USER_NOT_FOUND', '找不到使用者');
  const patch = {};
  if (name !== undefined) {
    const n = String(name).trim();
    if (!n || charLength(n) > 50) throw E.badRequest('NAME_INVALID', '姓名為必填且最多 50 字');
    patch.name = n;
  }
  if (role !== undefined && role !== u.role) {
    if (!auth.ROLES.includes(role)) throw E.badRequest('ROLE_INVALID', '身分須為學生、教師或管理員');
    if (u._id === admin._id) throw E.badRequest('SELF_ROLE_CHANGE', '不能變更自己的身分');
    if (u.role === 'teacher' && db.courses.count({ teacherId: u._id })) throw E.conflict('TEACHER_HAS_COURSES', '此教師仍有授課課程，請先將課程改派其他教師');
    patch.role = role;
    patch.tokenVersion = (u.tokenVersion || 0) + 1; // 身分變更後需重新登入
    if (role !== 'student') Object.assign(patch, { lineUserId: null, activeCourseId: null, lineConversationState: 'idle', lineHistory: [] });
  }
  if (isActive !== undefined) {
    if (u._id === admin._id && !isActive) throw E.badRequest('SELF_DISABLE', '不能停用自己的帳號');
    patch.isActive = !!isActive;
    if (!isActive) patch.tokenVersion = (u.tokenVersion || 0) + 1;
  }
  if (dailyAskLimit !== undefined) {
    if (dailyAskLimit === null || dailyAskLimit === -1) patch.dailyAskLimit = dailyAskLimit;
    else if (Number.isInteger(Number(dailyAskLimit)) && Number(dailyAskLimit) >= 0 && Number(dailyAskLimit) <= 1000) patch.dailyAskLimit = Number(dailyAskLimit);
    else throw E.badRequest('DAILY_LIMIT_INVALID', '每日提問上限須為 0～1000 的整數');
  }
  return auth.publicUser(db.users.update(userId, patch));
}

function listVideos({ q, status } = {}) {
  const db = getDb();
  const kw = String(q || '').trim().toLowerCase();
  return db.videos.find((v) => (!status || v.processing?.status === status) && (!kw || v.title.toLowerCase().includes(kw)), { sort: { createdAt: -1 } })
    .map((v) => {
      const course = db.courses.findById(v.courseId);
      const teacher = course ? db.users.findById(course.teacherId) : null;
      return { ...presentVideo(v, course), courseTitle: course?.title || '（課程已刪除）', teacherName: teacher?.name || '', mountedCourseCount: db.courses.count((c) => (c.videoIds || []).includes(v._id)) };
    });
}

function events({ limit = 50, before = null, type = null } = {}) {
  const db = getDb();
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  let items = db.usageLogs.find((e) => (!type || e.type === type) && (!before || e.createdAt < before), { sort: { createdAt: -1 } });
  const hasMore = items.length > lim;
  items = items.slice(0, lim).map((e) => {
    const u = e.userId ? db.users.findById(e.userId) : null;
    const c = e.courseId ? db.courses.findById(e.courseId) : null;
    return {
      _id: e._id, type: e.type, typeLabel: EVENT_LABELS[e.type] || e.type, userName: u?.name || (e.userId ? '（已刪除）' : '—'), userRole: u?.role || null,
      courseTitle: c ? c.title : e.courseTitle ? `${e.courseTitle}（已刪除）` : null, meta: e.meta || {}, createdAt: e.createdAt,
    };
  });
  return { items, hasMore, nextBefore: items.length ? items[items.length - 1].createdAt : null };
}

function monthlyStats() {
  const db = getDb();
  const since = taipeiMonthStart().toISOString();
  const logs = db.usageLogs.scan((e) => e.createdAt >= since);
  const count = (t) => logs.filter((e) => e.type === t).length;
  // 近 14 天每日提問數
  const days = [];
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400000);
    const key = new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10);
    days.push({ date: key, asks: 0 });
  }
  for (const e of db.usageLogs.scan({ type: 'ask' })) {
    const key = new Date(new Date(e.createdAt).getTime() + 8 * 3600000).toISOString().slice(0, 10);
    const day = days.find((x) => x.date === key);
    if (day) day.asks += 1;
  }
  const qs = db.questions.scan((q) => q.createdAt >= since);
  return {
    cards: { logins: count('login'), videoOpens: count('video_open'), asks: count('ask'), shortViews: count('short_view') },
    qa: {
      answered: qs.filter((q) => q.status === 'answered').length,
      noMatch: qs.filter((q) => q.status === 'no_match').length,
      failed: qs.filter((q) => q.status === 'failed').length,
      faqHits: qs.filter((q) => q.faqHit).length,
      line: qs.filter((q) => q.channel === 'line').length,
      web: qs.filter((q) => q.channel === 'web').length,
      tokens: qs.reduce((n, q) => n + (q.tokens || 0), 0),
      tokenQuota: config.qa.monthlyTokenQuotaGlobal,
    },
    daily: days,
  };
}

/** 依目前向量契約重新產生所有片段與 FAQ 的向量 */
async function reembedAll() {
  const db = getDb();
  const ctr = embedding.contract();
  const stale = db.segments.find((s) => s.embeddingModel !== ctr.model || s.embeddingDims !== ctr.dims);
  for (let i = 0; i < stale.length; i += 50) {
    const chunk = stale.slice(i, i + 50);
    const vecs = await embedding.embedDocuments(chunk.map((s) => s.text));
    db.store.transaction(() => chunk.forEach((s, k) => db.segments.update(s._id, { embedding: vecs[k], embeddingModel: ctr.model, embeddingDims: ctr.dims, embeddingProvider: ctr.provider })));
  }
  const faqCleared = db.faqs.count();
  faqCache.invalidateCourses(db.courses.find().map((c) => c._id));
  return { reembedded: stale.length, faqCleared, contract: ctr };
}

module.exports = { overview, listUsers, createUser, updateUser, listVideos, events, monthlyStats, reembedAll, EVENT_LABELS };
