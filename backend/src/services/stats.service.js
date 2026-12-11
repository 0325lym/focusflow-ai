'use strict';
/**
 * 儀表板統計（teacherStats、FR-19）：學生總覽、教師總覽。
 * 指向已刪除影片的紀錄合併為「內容已下架」。
 */
const { getDb } = require('../db');
const { taipeiWeekStart } = require('../utils/time');
const access = require('./courseAccess.service');
const { progressOf } = require('./enrollment.service');
const qa = require('./qa.service');

function studentDashboard(user) {
  const db = getDb();
  const readable = access.listReadableCoursesForStudent(user._id);
  const weekStart = taipeiWeekStart().toISOString();
  const mine = db.questions.find({ userId: user._id });
  const counted = mine.filter((q) => q.status !== 'failed');
  const answered = counted.filter((q) => q.status === 'answered').length;
  const noMatch = counted.filter((q) => q.status === 'no_match').length;
  const courseProgress = readable.map(({ course, enrollment }) => {
    const vids = access.courseVideos(course, { onlyCompleted: true });
    return {
      courseId: course._id,
      title: course.title,
      progress: progressOf(enrollment, course),
      watched: (enrollment.watchedVideoIds || []).filter((id) => vids.some((v) => v._id === id)).length,
      total: vids.length,
    };
  });
  const avg = courseProgress.length ? Math.round(courseProgress.reduce((n, c) => n + c.progress, 0) / courseProgress.length) : 0;
  return {
    cards: {
      weeklyAsks: counted.filter((q) => q.createdAt >= weekStart).length,
      avgProgress: avg,
      totalAsks: counted.length,
      hitRate: answered + noMatch ? Math.round((answered / (answered + noMatch)) * 100) : null,
    },
    courseProgress,
    recentQuestions: qa.myRecentQuestions(user, { limit: 6 }),
    quota: qa.quotaInfo(user),
    lineBound: !!user.lineUserId,
  };
}

function teacherDashboard(user) {
  const db = getDb();
  const courses = user.role === 'admin' ? db.courses.find() : db.courses.find({ teacherId: user._id });
  const courseIds = new Set(courses.map((c) => c._id));
  const videoIds = new Set(courses.flatMap((c) => c.videoIds || []));
  const videos = [...videoIds].map((id) => db.videos.findById(id)).filter(Boolean);
  const questions = db.questions.find((q) => courseIds.has(q.courseId) && q.askerRole === 'student');
  // 最常被引用的影片
  const citeCount = new Map();
  for (const q of questions) for (const s of q.sources || []) citeCount.set(s.videoId, (citeCount.get(s.videoId) || 0) + 1);
  const mostCited = [...citeCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([videoId, count]) => {
    const v = db.videos.findById(videoId);
    const anyQ = questions.find((q) => (q.sources || []).some((s) => s.videoId === videoId));
    const src = anyQ?.sources.find((s) => s.videoId === videoId);
    // 連到課程預覽用：取第一門包含這支影片、且由這位使用者管理的課程
    const course = courses.find((c) => (c.videoIds || []).includes(videoId));
    return { videoId, courseId: course?._id || null, title: v ? v.title : `${src?.videoTitle || '影片'}（內容已下架）`, available: !!v, count };
  });
  const recentVideos = videos.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 6).map((v) => ({
    _id: v._id, title: v.title, courseTitle: db.courses.findById(v.courseId)?.title || '', status: v.processing?.status,
    stage: v.processing?.stage, segmentCount: v.segmentCount || 0, createdAt: v.createdAt,
  }));
  const courseOverview = courses.map((c) => {
    const enrolls = db.enrollments.find({ courseId: c._id, status: 'active' });
    const avg = enrolls.length ? Math.round(enrolls.reduce((n, e) => n + progressOf(e, c), 0) / enrolls.length) : 0;
    const qs = questions.filter((q) => q.courseId === c._id);
    return {
      courseId: c._id, title: c.title, status: c.status, students: enrolls.length, avgProgress: avg,
      questions: qs.length, noMatch: qs.filter((q) => q.status === 'no_match').length,
    };
  });
  // 學生常問（未能回答的問題可作為補充教材參考）
  const unanswered = questions.filter((q) => q.status === 'no_match').sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 5)
    .map((q) => ({ question: q.question, courseTitle: db.courses.findById(q.courseId)?.title || '', createdAt: q.createdAt }));
  return {
    cards: {
      courses: courses.length,
      videos: videos.length,
      segments: videos.reduce((n, v) => n + (v.segmentCount || 0), 0),
      studentQuestions: questions.filter((q) => q.status !== 'failed').length,
    },
    recentVideos,
    mostCited,
    courseOverview,
    unanswered,
  };
}

module.exports = { studentDashboard, teacherDashboard };
