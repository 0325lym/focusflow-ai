'use strict';
/** 使用事件（usage_logs）：登入、註冊、提問、影片開啟/完成、短影音查看、LINE 綁定等 */
const { getDb } = require('../db');

const EVENT_TYPES = ['login', 'register', 'ask', 'video_open', 'video_complete', 'short_view', 'line_bind', 'line_unbind', 'password_reset', 'announcement', 'qa_scope_empty'];

function logEvent(type, { userId = null, courseId = null, meta = {} } = {}) {
  try {
    const db = getDb();
    const course = courseId ? db.courses.findById(courseId) : null;
    return db.usageLogs.insert({
      type,
      userId,
      courseId,
      courseTitle: course ? course.title : (meta.courseTitle || null),
      meta,
    });
  } catch (err) {
    console.warn('[usageLog] 寫入失敗：', err.message);
    return null;
  }
}

module.exports = { logEvent, EVENT_TYPES };
