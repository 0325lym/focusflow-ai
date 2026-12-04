'use strict';
/**
 * 修課名單（FR-06、UC-02）：以完整 Email 指派、CSV 匯入（最多 200 筆，無帳號者以學號為初始密碼建立）、
 * 撤銷（保留紀錄並清除該生 LINE 上的此課程範圍）。(studentId, courseId) 唯一，重新指派時恢復 active 並保留進度。
 */
const { getDb, isValidId } = require('../db');
const { E } = require('../utils/errors');
const { isValidEmail, normEmail, charLength } = require('../utils/text');
const { assertCanManageCourse, courseVideos } = require('./courseAccess.service');
const { hashPassword } = require('./auth.service');

function progressOf(en, course) {
  const vids = courseVideos(course, { onlyCompleted: true }).map((v) => v._id);
  if (!vids.length) return 0;
  const watched = (en.watchedVideoIds || []).filter((id) => vids.includes(id)).length;
  return Math.round((watched / vids.length) * 100);
}

function listRoster(user, courseId) {
  const course = assertCanManageCourse(user, courseId);
  const db = getDb();
  const rows = db.enrollments.find({ courseId }, { sort: { status: 1, assignedAt: -1 } }).map((en) => {
    const s = db.users.findById(en.studentId);
    return {
      _id: en._id,
      status: en.status,
      studentId: en.studentId,
      name: s ? s.name : '（帳號已刪除）',
      email: s ? s.email : '',
      studentNo: s ? s.studentNo || null : null,
      progress: progressOf(en, course),
      watchedCount: (en.watchedVideoIds || []).length,
      questionCount: db.questions.count({ userId: en.studentId, courseId }),
      assignedAt: en.assignedAt,
      revokedAt: en.revokedAt || null,
    };
  });
  return { course: { _id: course._id, title: course.title }, items: rows };
}

/** upsert：建立或重新啟用修課資格 */
function upsertEnrollment(student, course, actor) {
  const db = getDb();
  const now = new Date().toISOString();
  const existing = db.enrollments.findOne({ studentId: student._id, courseId: course._id });
  if (existing) {
    const wasRevoked = existing.status !== 'active';
    const updated = db.enrollments.update(existing._id, {
      status: 'active', assignedBy: actor._id, assignedAt: now, revokedBy: null, revokedAt: null,
    });
    return { enrollment: updated, created: false, reactivated: wasRevoked };
  }
  const en = db.enrollments.insert({
    studentId: student._id, courseId: course._id, status: 'active', assignedBy: actor._id, assignedAt: now,
    revokedBy: null, revokedAt: null, watchedVideoIds: [], openedVideoIds: [], progress: 0,
  });
  return { enrollment: en, created: true, reactivated: false };
}

function assign(user, courseId, email) {
  const course = assertCanManageCourse(user, courseId);
  const em = normEmail(email);
  if (!isValidEmail(em)) throw E.badRequest('EMAIL_INVALID', '請輸入學生完整的 Email');
  const student = getDb().users.findOne((u) => u.email === em && u.role === 'student' && u.isActive);
  if (!student) throw E.notFound('STUDENT_NOT_FOUND', '找不到符合此 Email 的啟用中學生帳號');
  const r = upsertEnrollment(student, course, user);
  return { ...r, student: { _id: student._id, name: student.name, email: student.email } };
}

function revoke(user, courseId, enrollmentOrStudentId) {
  assertCanManageCourse(user, courseId);
  if (!isValidId(enrollmentOrStudentId)) throw E.badRequest('INVALID_ID', '識別碼格式錯誤');
  const db = getDb();
  const en = db.enrollments.findOne((e) => e.courseId === courseId && e.status === 'active'
    && (e._id === enrollmentOrStudentId || e.studentId === enrollmentOrStudentId));
  if (!en) throw E.notFound('ENROLLMENT_NOT_FOUND', '找不到可撤銷的有效修課資格');
  const updated = db.enrollments.update(en._id, { status: 'revoked', revokedBy: user._id, revokedAt: new Date().toISOString() });
  clearLineScopeForCourse(en.studentId, courseId);
  return updated;
}

/** 撤銷或課程刪除時：清除該學生 LINE 上的此課程範圍與對話脈絡（圖 7-4-5） */
function clearLineScopeForCourse(studentId, courseId) {
  const db = getDb();
  const u = db.users.findById(studentId);
  if (u && u.activeCourseId === courseId) {
    db.users.update(u._id, { activeCourseId: null, lineConversationState: 'idle', lineHistory: [] });
  }
}

/** 解析 CSV（支援引號、UTF-8 BOM），第一列為「姓名、Email、學號」 */
function parseCsv(text) {
  const rows = [];
  let row = []; let field = ''; let inQ = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') { if (s[i + 1] === '"') { field += '"'; i += 1; } else inQ = false; } else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(field); field = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((f) => f.trim()));
}

const HEADER_ALIASES = {
  name: ['姓名', 'name', '名字'],
  email: ['email', 'e-mail', '電子郵件', '信箱'],
  studentNo: ['學號', 'studentno', 'student_no', 'studentid', 'student id', 'id'],
};

function importRoster(user, courseId, { csvText, rows: jsonRows }) {
  const course = assertCanManageCourse(user, courseId);
  let records;
  if (Array.isArray(jsonRows)) {
    records = jsonRows.map((r) => ({ name: String(r.name || '').trim(), email: String(r.email || '').trim(), studentNo: String(r.studentNo || '').trim() }));
  } else {
    if (typeof csvText !== 'string' || !csvText.trim()) throw E.badRequest('ROSTER_INVALID', '名單不是有效的 CSV 格式');
    if (csvText.includes(String.fromCharCode(0xfffd))) throw E.badRequest('ROSTER_ENCODING', '名單疑似不是 UTF-8 編碼，請另存為 UTF-8 CSV');
    const table = parseCsv(csvText);
    if (table.length < 2) throw E.badRequest('ROSTER_INVALID', '名單至少需包含標題列與一筆資料');
    const header = table[0].map((h) => h.toLowerCase());
    const idx = {};
    for (const [key, aliases] of Object.entries(HEADER_ALIASES)) idx[key] = header.findIndex((h) => aliases.includes(h));
    if (idx.name < 0 || idx.email < 0 || idx.studentNo < 0) throw E.badRequest('ROSTER_HEADER_INVALID', '第一列欄位須為「姓名、Email、學號」');
    records = table.slice(1).map((r) => ({ name: r[idx.name] || '', email: r[idx.email] || '', studentNo: r[idx.studentNo] || '' }));
  }
  if (!records.length) throw E.badRequest('ROSTER_INVALID', '名單沒有資料');
  if (records.length > 200) throw E.badRequest('ROSTER_TOO_LARGE', '單次匯入最多 200 筆');

  const db = getDb();
  const seen = new Set();
  const result = { created: 0, enrolled: 0, reactivated: 0, alreadyEnrolled: 0, skipped: [] };
  db.store.transaction(() => {
    records.forEach((r, i) => {
      const line = i + 2;
      const em = normEmail(r.email);
      const skip = (reason) => result.skipped.push({ line, name: r.name, email: r.email, reason });
      if (!r.name) return skip('姓名空白');
      if (charLength(r.name) > 50) return skip('姓名超過 50 字');
      if (!isValidEmail(em)) return skip('Email 格式錯誤');
      if (seen.has(em)) return skip('檔內重複');
      seen.add(em);
      let student = db.users.findOne({ email: em });
      if (student) {
        if (student.role !== 'student') return skip('此帳號不是學生');
        if (!student.isActive) return skip('帳號已停用');
      } else {
        if (charLength(r.studentNo) < 8) return skip('學號過短（作為初始密碼需至少 8 碼）');
        student = db.users.insert({
          name: r.name, email: em, passwordHash: hashPassword(r.studentNo), role: 'student', isActive: true,
          studentNo: r.studentNo, mustChangePassword: true, lineUserId: null, lineConversationState: 'idle',
          activeCourseId: null, lineHistory: [], hasAvatar: false, dailyAskLimit: null, tokenVersion: 0, createdBy: user._id,
        });
        result.created += 1;
      }
      const existing = db.enrollments.findOne({ studentId: student._id, courseId: course._id });
      if (existing && existing.status === 'active') { result.alreadyEnrolled += 1; return undefined; }
      const up = upsertEnrollment(student, course, user);
      if (up.reactivated) result.reactivated += 1; else result.enrolled += 1;
      return undefined;
    });
  });
  return { ...result, total: records.length };
}

module.exports = { listRoster, assign, revoke, importRoster, parseCsv, progressOf, upsertEnrollment, clearLineScopeForCourse };
