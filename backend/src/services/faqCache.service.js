'use strict';
/**
 * FAQ 兩層快取（FR-16）：
 * 1. 正規化文字完全相同；2. 問題向量餘弦相似度 ≥ 0.95。
 * 只快取 answered 的回答（no_match 不快取）；命中時重新驗證引用片段仍存在。
 * 影片刪除、重新處理完成、掛載/解除掛載、課程刪除時清除該課程快取；教師/管理員可手動清除。
 */
const config = require('../config');
const { getDb } = require('../db');
const { normalizeQuestion } = require('../utils/text');
const { cosineSimilarity } = require('../utils/vectorSimilarity');
const { matchesContract, contract } = require('./embedding.service');

function lookup(courseId, question, queryEmbedding) {
  if (!config.qa.faqEnabled) return null;
  const db = getDb();
  const norm = normalizeQuestion(question);
  const faqs = db.faqs.scan({ courseId });
  let hit = faqs.find((f) => f.normalizedQuestion === norm);
  let similarity = hit ? 1 : 0;
  if (!hit && queryEmbedding) {
    for (const f of faqs) {
      if (!matchesContract(f)) continue;
      const s = cosineSimilarity(queryEmbedding, f.embedding);
      if (s >= config.qa.faqSimilarity && s > similarity) { hit = f; similarity = s; }
    }
  }
  if (!hit) return null;
  // 引用片段重新驗證：任一片段已不存在或影片已不在課程中即作廢此快取
  const course = db.courses.findById(courseId);
  const valid = (hit.sources || []).every((s) => db.segments.findById(s.segmentId) && (course?.videoIds || []).includes(s.videoId));
  if (!valid) { db.faqs.delete(hit._id); return null; }
  db.faqs.update(hit._id, (d) => { d.hitCount = (d.hitCount || 0) + 1; d.lastHitAt = new Date().toISOString(); });
  return { faq: hit, similarity };
}

function store({ courseId, question, answer, sources, embedding }) {
  if (!config.qa.faqEnabled || !sources?.length) return null;
  const db = getDb();
  const norm = normalizeQuestion(question);
  if (!norm || db.faqs.findOne({ courseId, normalizedQuestion: norm })) return null;
  const c = contract();
  const doc = db.faqs.insert({
    courseId, question, normalizedQuestion: norm, answer, sources, embedding,
    embeddingModel: c.model, embeddingDims: c.dims, hitCount: 0, lastHitAt: null,
  });
  // 容量淘汰：超過上限時移除命中次數最少且最舊者
  const all = db.faqs.find({ courseId });
  if (all.length > config.qa.faqCapacityPerCourse) {
    all.sort((a, b) => (a.hitCount - b.hitCount) || (a.createdAt < b.createdAt ? -1 : 1));
    for (const f of all.slice(0, all.length - config.qa.faqCapacityPerCourse)) db.faqs.delete(f._id);
  }
  return doc;
}

function invalidateCourse(courseId) {
  return getDb().faqs.deleteMany({ courseId });
}

function invalidateCourses(courseIds) {
  let n = 0;
  for (const id of new Set(courseIds)) n += invalidateCourse(id);
  return n;
}

function list(courseId) {
  return getDb().faqs.find({ courseId }, { sort: { hitCount: -1, createdAt: -1 } })
    .map(({ embedding, ...rest }) => rest);
}

/** 課程頁的建議問題：已有快取、而且至少兩位同學問過（只有一個人問過的題目可能含個人內容，不顯示給別人看） */
function popular(courseId, limit = 3) {
  const db = getDb();
  const asked = new Map();
  for (const q of db.questions.scan({ courseId })) {
    if (q.askerRole !== 'student' || q.status !== 'answered') continue;
    const s = asked.get(q.normalizedQuestion) || { count: 0, users: new Set() };
    s.count += 1;
    s.users.add(q.userId);
    asked.set(q.normalizedQuestion, s);
  }
  return db.faqs.find({ courseId })
    .map((f) => ({ question: f.question, ...asked.get(f.normalizedQuestion) }))
    .filter((f) => f.users?.size >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((f) => f.question);
}

module.exports = { lookup, store, invalidateCourse, invalidateCourses, list, popular };
