'use strict';
/**
 * 影片提問熱區：統計學生提問的回答引用了影片的哪些時段。
 * 依需要即時從 questions 計算（資料量小，不另外維護計數）。
 * 學生只拿到每段的次數；課程教師與管理員另外拿到該段的提問內容（不含學生身分）。
 */
const { getDb, isValidId } = require('../db');
const { E } = require('../utils/errors');
const access = require('./courseAccess.service');

const BIN_COUNT = 40;
const MAX_QUESTIONS_PER_BIN = 20;

const round2 = (x) => Math.round(x * 100) / 100;
const finite = (x, d) => (Number.isFinite(x) ? x : d);

/**
 * @param {{ questions: object[], videoId: string, durationSec: number, binCount?: number, includeQuestions?: boolean }} p
 * @returns {{ durationSec: number, binSec: number, bins: { startSec: number, endSec: number, count: number, questions?: { question: string, askedAt: string }[] }[], max: number, total: number }}
 */
function buildHeatmap({ questions, videoId, durationSec, binCount = BIN_COUNT, includeQuestions = false }) {
  const duration = durationSec > 0 ? durationSec : binCount;
  const binSec = duration / binCount;
  const bins = Array.from({ length: binCount }, (_, i) => ({
    startSec: round2(i * binSec),
    endSec: round2((i + 1) * binSec),
    count: 0,
    ...(includeQuestions ? { questions: [] } : {}),
  }));
  const ordered = [...(questions || [])].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  let total = 0;
  for (const q of ordered) {
    const hit = new Set();
    for (const s of q.sources || []) {
      if (s.videoId !== videoId) continue;
      const start = Math.min(Math.max(finite(s.startSec, 0), 0), duration);
      const end = Math.min(Math.max(finite(s.endSec, start), start), duration);
      const from = Math.min(binCount - 1, Math.floor(start / binSec));
      const to = Math.min(binCount - 1, Math.floor(Math.max(end - 1e-9, start) / binSec));
      for (let i = from; i <= to; i += 1) hit.add(i);
    }
    if (!hit.size) continue;
    total += 1;
    for (const i of hit) {
      bins[i].count += 1;
      if (includeQuestions && bins[i].questions.length < MAX_QUESTIONS_PER_BIN) {
        bins[i].questions.push({ question: q.question, askedAt: q.createdAt });
      }
    }
  }
  return { durationSec: round2(duration), binSec: round2(binSec), bins, max: Math.max(0, ...bins.map((b) => b.count)), total };
}

function heatmapFor(user, courseId, videoId) {
  const course = access.assertCanReadCourse(user, courseId);
  if (!isValidId(videoId) || !(course.videoIds || []).includes(videoId)) throw E.forbidden('VIDEO_NOT_IN_COURSE', '影片不屬於此課程');
  const db = getDb();
  const video = db.videos.findById(videoId);
  const last = db.segments.findOne({ videoId }, { sort: { order: -1 } });
  const durationSec = Math.max(video?.durationSec || 0, last?.endSec || 0);
  const questions = db.questions.scan((q) => q.courseId === courseId && q.askerRole === 'student' && q.status === 'answered');
  return buildHeatmap({ questions, videoId, durationSec, includeQuestions: user.role !== 'student' });
}

module.exports = { buildHeatmap, heatmapFor, BIN_COUNT };
