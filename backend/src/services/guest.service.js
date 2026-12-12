'use strict';
/**
 * 訪客（現場掃 QR code 體驗）：免註冊，每人一個自己的學生帳號，只能進入示範課程。
 * 共用示範學生的話，全場會共用每日提問次數，也會看到彼此的對話。
 */
const crypto = require('node:crypto');
const config = require('../config');
const { getDb } = require('../db');
const { E } = require('../utils/errors');
const { taipeiDayStart } = require('../utils/time');
const { signToken, publicUser } = require('./auth.service');
const { upsertEnrollment } = require('./enrollment.service');
const { logEvent } = require('./usageLog.service');

/** 有示範影片、已發布的課程；老師自己建立的課程不對訪客開放 */
function demoCourses() {
  const db = getDb();
  const demoVideoIds = new Set(db.videos.find({ demo: true }).map((v) => v._id));
  return db.courses.find({ status: 'published' }, { sort: { createdAt: 1 } })
    .filter((c) => (c.videoIds || []).some((id) => demoVideoIds.has(id)));
}

function enter() {
  if (!config.features.guestLogin) throw E.notFound('ROUTE_NOT_FOUND', '目前沒有開放訪客體驗');
  const db = getDb();
  const since = taipeiDayStart().toISOString();
  if (db.users.count((u) => u.isGuest && u.createdAt >= since) >= config.auth.guestDailyLimit) {
    throw E.tooMany('GUEST_LIMIT_REACHED', '今天的訪客名額已滿，請改用註冊帳號');
  }
  const courses = demoCourses();
  if (!courses.length) throw E.notFound('GUEST_NO_COURSE', '目前沒有可以體驗的示範課程');

  const id = crypto.randomBytes(8).toString('hex');
  const user = db.users.insert({
    name: `訪客 ${id.slice(0, 4).toUpperCase()}`, email: `guest-${id}@guest.focusflow.local`,
    passwordHash: '!', // 不是有效的雜湊，任何密碼都登入不了
    role: 'student', isActive: true, isGuest: true,
    lineUserId: null, lineConversationState: 'idle', activeCourseId: null, lineHistory: [],
    hasAvatar: false, dailyAskLimit: null, tokenVersion: 0,
  });
  for (const c of courses) upsertEnrollment(user, c, { _id: c.teacherId });
  logEvent('guest_enter', { userId: user._id });
  return { token: signToken(user), user: publicUser(user), courseId: courses[0]._id };
}

module.exports = { enter };
