'use strict';
/**
 * 課程存取授權（FR-07、NFR-01）：
 * - 管理權：課程教師本人或管理員
 * - 讀取權（學生）：有效修課（active）且課程已發布（published）
 */
const { getDb, isValidId } = require('../db');
const { E } = require('../utils/errors');

function getCourseOr404(courseId) {
  if (!isValidId(courseId)) throw E.badRequest('INVALID_ID', '課程識別碼格式錯誤');
  const c = getDb().courses.findById(courseId);
  if (!c) throw E.notFound('COURSE_NOT_FOUND', '找不到課程');
  return c;
}

function canManage(user, course) {
  return !!user && !!course && (user.role === 'admin' || (user.role === 'teacher' && course.teacherId === user._id));
}

function assertCanManageCourse(user, courseId) {
  const course = getCourseOr404(courseId);
  if (!canManage(user, course)) throw E.forbidden('COURSE_FORBIDDEN', '只有課程教師或管理員可以管理此課程');
  return course;
}

function activeEnrollment(studentId, courseId) {
  return getDb().enrollments.findOne({ studentId, courseId, status: 'active' });
}

function studentCanRead(studentId, course) {
  return course && course.status === 'published' && !!activeEnrollment(studentId, course._id);
}

/** 學生、教師、管理員讀取課程內容的統一判斷 */
function assertCanReadCourse(user, courseId) {
  const course = getCourseOr404(courseId);
  if (user.role === 'student') {
    if (!studentCanRead(user._id, course)) throw E.forbidden('COURSE_ACCESS_DENIED', '沒有此課程的存取權（需有效修課且課程已發布）');
    return course;
  }
  if (!canManage(user, course)) throw E.forbidden('COURSE_FORBIDDEN', '沒有此課程的存取權');
  return course;
}

/** 學生可存取的課程（有效修課且已發布） */
function listReadableCoursesForStudent(studentId) {
  const db = getDb();
  const enrolls = db.enrollments.find({ studentId, status: 'active' });
  const out = [];
  for (const en of enrolls) {
    const c = db.courses.findById(en.courseId);
    if (c && c.status === 'published') out.push({ course: c, enrollment: en });
  }
  return out;
}

/** 課程中已完成處理、可供觀看與檢索的影片 */
function courseVideos(course, { onlyCompleted = false } = {}) {
  const db = getDb();
  const vids = (course.videoIds || []).map((id) => db.videos.findById(id)).filter(Boolean);
  return onlyCompleted ? vids.filter((v) => v.processing?.status === 'completed') : vids;
}

module.exports = {
  getCourseOr404, canManage, assertCanManageCourse, assertCanReadCourse, activeEnrollment,
  studentCanRead, listReadableCoursesForStudent, courseVideos,
};
