'use strict';
/**
 * 問答主流程（qa.service，圖 7-4-4）：
 * 前置檢查（字數、編碼、課程權限、每日提問次數、每月用量配額）→ 4xx 拒絕不寫入 questions；
 * 無對話歷史時先查 FAQ 快取 → 查詢向量 → 只在該課程已完成影片的片段中檢索（不設最低相似度，取前 15）
 * → 回答生成（固定「片段不足」文字記為 no_match）→ 引用組裝 → 寫入 questions 與 usage_logs。
 * 檢索或生成發生 provider/系統錯誤時記為 failed。
 */
const config = require('../config');
const { getDb } = require('../db');
const { E, AppError } = require('../utils/errors');
const { normalizeQuestion, looksMojibake, charLength, keyTerms, termOverlap } = require('../utils/text');
const { taipeiDayStart, taipeiMonthStart } = require('../utils/time');
const { cosineSimilarity, toAtlasScore } = require('../utils/vectorSimilarity');
const access = require('./courseAccess.service');
const embedding = require('./embedding.service');
const answerGen = require('./answerGeneration.service');
const faqCache = require('./faqCache.service');
const { youtubeLinkAt } = require('./video.service');
const { logEvent } = require('./usageLog.service');

// ---------------- 前置檢查 ----------------
function validateQuestion(question) {
  const q = String(question ?? '').trim();
  if (!q) throw E.badRequest('QUESTION_REQUIRED', '請輸入問題');
  if (looksMojibake(q)) throw E.badRequest('QUESTION_ENCODING_INVALID', '問題疑似非 UTF-8 編碼或含亂碼，請重新輸入');
  if (charLength(q) > config.qa.maxQuestionLength) throw E.badRequest('QUESTION_TOO_LONG', `問題最多 ${config.qa.maxQuestionLength} 個字`);
  return q;
}

function dailyLimitFor(user) {
  if (user.role !== 'student') return Infinity;
  if (user.dailyAskLimit === -1) return Infinity;
  if (Number.isInteger(user.dailyAskLimit) && user.dailyAskLimit >= 0) return user.dailyAskLimit;
  return config.qa.dailyAskLimit;
}

function todayCount(userId) {
  const since = taipeiDayStart().toISOString();
  return getDb().questions.count((q) => q.userId === userId && q.createdAt >= since && q.status !== 'failed');
}

function quotaInfo(user) {
  const limit = dailyLimitFor(user);
  const used = todayCount(user._id);
  return { limit: Number.isFinite(limit) ? limit : null, used, remaining: Number.isFinite(limit) ? Math.max(0, limit - used) : null, maxQuestionLength: config.qa.maxQuestionLength };
}

function assertDailyLimit(user) {
  const limit = dailyLimitFor(user);
  if (Number.isFinite(limit) && todayCount(user._id) >= limit) {
    throw E.tooMany('DAILY_ASK_LIMIT_REACHED', `今天的提問次數已用完（每日 ${limit} 次，網頁與 LINE 合併計算），明天會自動恢復`);
  }
}

function monthTokens(filter) {
  const since = taipeiMonthStart().toISOString();
  let n = 0;
  for (const q of getDb().questions.scan((x) => x.createdAt >= since && filter(x))) n += q.tokens || 0;
  return n;
}

function assertMonthlyQuota(user) {
  if (monthTokens(() => true) >= config.qa.monthlyTokenQuotaGlobal) throw E.tooMany('MONTHLY_QUOTA_EXCEEDED', '本月全站 AI 用量已達上限，請下個月再試或聯絡管理員');
  if (user.role === 'student' && monthTokens((q) => q.userId === user._id) >= config.qa.monthlyTokenQuotaPerUser) {
    throw E.tooMany('USER_MONTHLY_QUOTA_EXCEEDED', '你本月的 AI 用量已達上限，請下個月再試');
  }
}

function precheck(user, courseId, question) {
  const q = validateQuestion(question);
  const course = access.assertCanReadCourse(user, courseId);
  assertDailyLimit(user);
  assertMonthlyQuota(user);
  return { q, course };
}

// ---------------- 追問句補主題（contextualQuestion） ----------------
// 指代前文（「那…」「它…」「這個…」）一定是追問；其他問題只有在自己幾乎沒有關鍵詞時（「為什麼？」「差別在哪？」）才補上前一題主題，
// 避免「為什麼深度學習像黑盒子？」這種完整的新問題被混進上一題的關鍵詞
const REFERS_BACK = /^(那|那它|那這|那他|它|他|她|這個|那個|這些|那些|其|此|上述|剛剛|前面|還有|然後|所以)|它|它們|這個|那個|上面|剛才|前述/;
const MIN_OWN_TERMS = 2;
function contextualize(question, history) {
  const lastUser = [...(history || [])].reverse().find((h) => h.role === 'user');
  if (!lastUser) return question;
  if (REFERS_BACK.test(question) || keyTerms(question).length < MIN_OWN_TERMS) return `${lastUser.content} ${question}`;
  return question;
}

// ---------------- 檢索 ----------------
// 關鍵詞命中加權：向量（特別是本機雜湊向量）對短問句不穩定，以關鍵詞命中補強召回，形成混合排序
const LEXICAL_WEIGHT = 0.3;

function retrieve(course, queryVec, topK = config.qa.topK, queryText = '') {
  const db = getDb();
  const vids = access.courseVideos(course, { onlyCompleted: true });
  const titleOf = new Map(vids.map((v) => [v._id, v]));
  const ids = new Set(vids.map((v) => v._id));
  const c = embedding.contract();
  const candidates = db.segments.scan((s) => ids.has(s.videoId) && s.embeddingModel === c.model && s.embeddingDims === c.dims);
  const terms = queryText ? keyTerms(queryText) : [];
  const scored = candidates.map((s) => {
    const cos = queryVec ? cosineSimilarity(queryVec, s.embedding) : 0; // 拿不到問題向量時只靠關鍵詞
    const lexical = terms.length ? termOverlap(terms, s.text) / terms.length : 0;
    return { s, cos, lexical, rank: cos + lexical * LEXICAL_WEIGHT };
  })
    .sort((a, b) => b.rank - a.rank)
    .slice(0, topK)
    .map(({ s, cos, lexical, rank }) => {
      const lower = String(s.text || '').normalize('NFKC').toLowerCase();
      return {
        segmentId: s._id, videoId: s.videoId, videoTitle: titleOf.get(s.videoId)?.title || '', startSec: s.startSec, endSec: s.endSec,
        text: s.text, score: round4(cos), atlasScore: round4(toAtlasScore(cos)),
        cos: round4(cos), lexical: round4(lexical), rank: round4(rank), matchedTerms: terms.filter((w) => lower.includes(w)),
      };
    });
  return { scored, scopeVideoCount: vids.length, candidateCount: candidates.length, terms };
}

const round4 = (x) => Math.round(x * 10000) / 10000;

/** 檢索過程（給前端「檢索過程」面板）：只存分數與片段開頭，不存全文 */
function buildTrace({ mode, question, retrievalQuery, terms = [], scored = [], used = [], candidateCount = 0, scopeVideoCount = 0, faq = null }) {
  const ctr = embedding.contract();
  const usedSet = new Set(used);
  return {
    mode,
    question,
    retrievalQuery,
    contextualized: retrievalQuery !== question,
    terms,
    embedding: { provider: ctr.provider, model: ctr.model, dims: ctr.dims },
    lexicalWeight: LEXICAL_WEIGHT,
    topK: config.qa.topK,
    candidateCount,
    scopeVideoCount,
    candidates: scored.map((c, i) => ({
      segmentId: c.segmentId, videoId: c.videoId, videoTitle: c.videoTitle, startSec: c.startSec, endSec: c.endSec,
      preview: [...String(c.text || '')].slice(0, 40).join(''),
      cos: c.cos, lexical: c.lexical, matchedTerms: c.matchedTerms, rank: c.rank, used: usedSet.has(i),
    })),
    faq,
  };
}

function toSource(seg, video) {
  return {
    segmentId: seg.segmentId,
    videoId: seg.videoId,
    videoTitle: seg.videoTitle,
    startSec: seg.startSec,
    endSec: seg.endSec,
    text: seg.text,
    score: seg.score,
    youtubeLink: video ? youtubeLinkAt(video, seg.startSec) : null,
  };
}

function recordQuestion(doc) {
  return getDb().questions.insert(doc);
}

/**
 * 檢索＋產生回答（不寫入任何資料）：學生提問與一鍵評測共用，評測結果才代表學生實際拿到的回答。
 */
async function retrieveAndAnswer({ course, question, retrievalQuery, qVec, turns = [], allowFallback = false, providerDown = false }) {
  const db = getDb();
  const { scored, scopeVideoCount, candidateCount, terms } = retrieve(course, qVec, config.qa.topK, retrievalQuery);
  let gen;
  if (!candidateCount) {
    gen = { status: 'no_match', answer: config.qa.noAnswerText, used: [], tokens: 0 };
  } else {
    gen = await answerGen.generateAnswer({ question, retrievalQuery, segments: scored, history: turns, allowFallback, providerDown });
  }
  if (gen.status === 'answered' && answerGen.isNoAnswerReply(gen.answer)) gen = { ...gen, status: 'no_match', answer: config.qa.noAnswerText, used: [] };
  const sources = gen.status === 'answered'
    ? gen.used.map((i) => scored[i]).filter(Boolean).map((s) => toSource(s, db.videos.findById(s.videoId)))
    : [];
  const tokens = gen.tokens || (charLength(question) + charLength(gen.answer) + scored.reduce((n, s) => n + charLength(s.text), 0));
  const trace = buildTrace({
    mode: 'retrieval', question, retrievalQuery, terms, scored, candidateCount, scopeVideoCount,
    used: gen.status === 'answered' ? gen.used : [],
  });
  return { gen, scored, sources, tokens, trace, scopeVideoCount, candidateCount };
}

/** 評測用：單次提問（不走 FAQ、沒有對話脈絡、不記錄提問與用量、不受每日上限限制） */
async function answerOnce(course, question) {
  const q = validateQuestion(question);
  const started = Date.now();
  const qVec = await embedding.embedQuery(q);
  const r = await retrieveAndAnswer({ course, question: q, retrievalQuery: q, qVec });
  return { status: r.gen.status, answer: r.gen.answer, sources: r.sources, scored: r.scored, trace: r.trace, latencyMs: Date.now() - started };
}

/** 學生（或課程管理者預覽）提問 */
async function ask(user, { courseId, question, history = [], channel = 'web', conversationId = null }) {
  const { q, course } = precheck(user, courseId, question);
  const started = Date.now();
  const db = getDb();
  const base = {
    userId: user._id, askerRole: user.role, courseId, conversationId, channel, question: q,
    normalizedQuestion: normalizeQuestion(q), provider: answerGen.providerName(),
  };
  const turns = (history || []).slice(-config.qa.maxConversationTurns * 2);
  let retrievalQuery = q;
  let qVec = null;
  try {
    retrievalQuery = contextualize(q, turns);
    let providerDown = false;
    try {
      qVec = await embedding.embedQuery(retrievalQuery);
    } catch (err) {
      if (!answerGen.isProviderError(err)) throw err;
      console.warn(`[qa] ${err.message}；這題只用關鍵詞檢索`);
      providerDown = true;
    }
    const ctr = embedding.contract();

    if (!turns.length) {
      const hit = faqCache.lookup(courseId, q, qVec);
      if (hit) {
        const sources = (hit.faq.sources || []).map((s) => toSource(s, db.videos.findById(s.videoId)));
        const trace = buildTrace({
          mode: 'faq', question: q, retrievalQuery,
          faq: { similarity: round4(hit.similarity), threshold: config.qa.faqSimilarity, matchedQuestion: hit.faq.question },
        });
        const rec = recordQuestion({
          ...base, retrievalQuery, answer: hit.faq.answer, status: 'answered', faqHit: true, faqId: hit.faq._id,
          faqSimilarity: round4(hit.similarity), sources, trace, embedding: qVec, embeddingModel: ctr.model,
          embeddingDims: ctr.dims, tokens: charLength(q), latencyMs: Date.now() - started,
        });
        logEvent('ask', { userId: user._id, courseId, meta: { channel, status: 'answered', faqHit: true } });
        return { questionId: rec._id, status: 'answered', answer: hit.faq.answer, sources, faqHit: true, trace, quota: quotaInfo(user) };
      }
    }

    const { gen, scored, sources, tokens, trace, scopeVideoCount, candidateCount } = await retrieveAndAnswer({ course, question: q, retrievalQuery, qVec, turns, allowFallback: true, providerDown });
    if (!candidateCount) logEvent('qa_scope_empty', { userId: user._id, courseId, meta: { scopeVideoCount } });
    const rec = recordQuestion({
      ...base, ...(gen.fallback ? { provider: answerGen.TEMPLATE_PROVIDER } : {}),
      retrievalQuery, answer: gen.answer, status: gen.status, faqHit: false, sources, trace,
      retrieved: scored.map((s) => ({ segmentId: s.segmentId, videoId: s.videoId, score: s.score })),
      embedding: qVec, embeddingModel: ctr.model, embeddingDims: ctr.dims, tokens, latencyMs: Date.now() - started,
    });
    if (gen.status === 'answered' && !turns.length && !gen.fallback && qVec) { // 備援回答較粗略，不留給之後的人
      faqCache.store({ courseId, question: q, answer: gen.answer, sources: sources.map(({ youtubeLink, ...s }) => s), embedding: qVec });
    }
    logEvent('ask', { userId: user._id, courseId, meta: { channel, status: gen.status, faqHit: false, ...(gen.fallback ? { fallback: true } : {}) } });
    return { questionId: rec._id, status: gen.status, answer: gen.answer, sources, faqHit: false, trace, quota: quotaInfo(user) };
  } catch (err) {
    if (err instanceof AppError && err.status < 500 && err.code !== 'AI_PROVIDER_ERROR') throw err;
    const rec = recordQuestion({
      ...base, retrievalQuery, answer: null, status: 'failed', faqHit: false, sources: [], tokens: 0,
      error: String(err.message || err).slice(0, 300), latencyMs: Date.now() - started,
    });
    logEvent('ask', { userId: user._id, courseId, meta: { channel, status: 'failed' } });
    const e = new AppError(502, 'QA_FAILED', '暫時無法回答，請稍後按「重新嘗試」', { questionId: rec._id });
    throw e;
  }
}

/** 呈現時標記已下架的來源（影片已刪除） */
function presentSources(sources) {
  const db = getDb();
  return (sources || []).map((s) => {
    const v = db.videos.findById(s.videoId);
    return { ...s, available: !!v, videoTitle: v ? v.title : `${s.videoTitle || '影片'}（內容已下架）`, youtubeLink: v ? youtubeLinkAt(v, s.startSec) : null };
  });
}

function myRecentQuestions(user, { courseId, limit = 10 } = {}) {
  const db = getDb();
  return db.questions.find((x) => x.userId === user._id && (!courseId || x.courseId === courseId), { sort: { createdAt: -1 }, limit })
    .map((x) => ({
      _id: x._id, question: x.question, status: x.status, channel: x.channel, courseId: x.courseId,
      courseTitle: db.courses.findById(x.courseId)?.title || '（課程已刪除）', createdAt: x.createdAt,
    }));
}

module.exports = { ask, answerOnce, precheck, validateQuestion, quotaInfo, dailyLimitFor, todayCount, contextualize, retrieve, presentSources, myRecentQuestions };
