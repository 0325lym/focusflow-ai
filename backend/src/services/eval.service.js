'use strict';
/**
 * 一鍵評測（手冊第 10 章）：用固定題庫對示範課程逐題提問並計分，保存設定、模型契約與原始輸出，可重現。
 * - 不走 FAQ 快取、不寫入提問紀錄與用量、不占學生的每日額度
 * - 有 Gemini 時另由 AI 評審以完整逐字稿評分；沒有時只計算可重現的指標
 * - 背景逐題執行（每題用 setTimeout 接下一題，展示版的 Service Worker 也能撐到跑完）
 */
const { getDb } = require('../db');
const config = require('../config');
const { E } = require('../utils/errors');
const bank = require('../eval/bank');
const { scoreItem, summarize } = require('../eval/score');
const { judgeAnswer } = require('../eval/judge');
const content = require('../scripts/demoContent');
const qa = require('./qa.service');
const answerGen = require('./answerGeneration.service');
const embedding = require('./embedding.service');

const snippet = (s, n) => { const c = [...String(s || '')]; return c.length > n ? `${c.slice(0, n).join('')}…` : c.join(''); };

/** 找出示範課程與影片：課程代號 → 課程、影片 id → 「課程代號-第幾支」 */
function demoCatalog() {
  const db = getDb();
  const courses = {};
  const keyOfVideo = new Map();
  for (const c of content) {
    const candidates = db.courses.scan((x) => x.title === c.title);
    const course = candidates.find((x) => (x.videoIds || []).some((id) => db.videos.findById(id)?.demo));
    if (!course) continue;
    courses[c.key] = course;
    c.videos.forEach((v, i) => {
      const found = (course.videoIds || []).map((id) => db.videos.findById(id)).find((x) => x && x.title === v.title);
      if (found) keyOfVideo.set(found._id, `${c.key}-${i + 1}`);
    });
  }
  return { courses, keyOfVideo };
}

/** 評審用的參考資料：課程所有影片的完整逐字稿（依影片、片段順序） */
function courseReference(course) {
  const db = getDb();
  return (course.videoIds || []).map((id) => db.videos.findById(id)).filter(Boolean).map((v) => {
    const text = db.segments.scan({ videoId: v._id }).sort((a, b) => a.order - b.order).map((s) => s.text).join('');
    return `《${v.title}》${text}`;
  }).join('\n');
}

function present(run, { withItems = true } = {}) {
  if (!run) return null;
  const { items, ...rest } = run;
  return withItems ? run : rest;
}

function startRun(user, { judge = true } = {}) {
  const db = getDb();
  if (db.evalRuns.findOne({ status: 'running' })) throw E.conflict('EVAL_RUNNING', '已經有一次評測正在執行，請等它跑完');
  const { courses } = demoCatalog();
  const missing = [...new Set(bank.map((b) => b.course))].filter((k) => !courses[k]);
  if (missing.length) throw E.badRequest('EVAL_DEMO_MISSING', '找不到示範課程，請先重建示範資料（npm run seed:reset）');
  const useJudge = Boolean(judge) && config.ai.useGeminiAnswer;
  const now = new Date().toISOString();
  const run = db.evalRuns.insert({
    status: 'running', startedBy: user._id, startedAt: now, finishedAt: null, error: null,
    settings: {
      bankVersion: bank.BANK_VERSION, total: bank.length, faq: false, topK: config.qa.topK,
      answerProvider: answerGen.providerName(), answerModel: config.ai.useGeminiAnswer ? config.ai.geminiAnswerModel : null,
      embedding: embedding.contract(), judge: useJudge, judgeModel: useJudge ? config.ai.geminiAnswerModel : null,
      judgeRequested: Boolean(judge),
    },
    progress: { done: 0, total: bank.length },
    items: [],
    summary: null,
  });
  setTimeout(() => step(run._id, 0), 0);
  return present(run, { withItems: false });
}

const QUOTA_MAX_WAITS = 5;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Gemini 免費額度有每分鐘上限，50 題連續執行一定會碰到：照 Gemini 給的時間等待後再試同一題。
 * 每日額度用完，或等了很多次仍然不行時，丟出 stopRun 讓整次評測停止（不要把後面的題目都記成失敗）。
 */
async function withQuotaWait(fn, { sleep = sleepMs, onWait = () => {} } = {}) {
  for (let waits = 0; ; waits += 1) {
    try {
      return await fn();
    } catch (err) {
      if (err.httpStatus !== 429) throw err;
      if (err.dailyQuota || waits >= QUOTA_MAX_WAITS) throw Object.assign(new Error(err.message), { stopRun: true });
      const ms = (err.retryAfterMs || 20000) + 1000;
      onWait(ms);
      await sleep(ms);
    }
  }
}

async function runItem(item, ctx) {
  const course = ctx.courses[item.course];
  const base = { id: item.id, type: item.type, course: item.course, q: item.q, expect: item.expect };
  let r;
  try {
    r = await withQuotaWait(() => qa.answerOnce(course, item.q), { onWait: ctx.onWait });
  } catch (err) {
    if (err.stopRun) throw err;
    return { ...base, status: 'failed', error: String(err.message || err).slice(0, 300), latencyMs: 0, judge: null };
  }
  const toSeg = (s) => ({ videoKey: ctx.keyOfVideo.get(s.videoId) || null, text: s.text });
  const score = scoreItem(item, { status: r.status, ranked: r.scored.map(toSeg), cited: r.sources.map(toSeg) });
  let judge = null;
  let judgeError = null;
  if (ctx.useJudge) {
    try {
      ctx.refs[item.course] = ctx.refs[item.course] || courseReference(course);
      judge = await withQuotaWait(() => judgeAnswer({ question: item.q, answer: r.answer, type: item.type, reference: ctx.refs[item.course] }), { onWait: ctx.onWait });
    } catch (err) {
      if (err.stopRun) throw err;
      judgeError = String(err.message || err).slice(0, 200);
    }
  }
  return {
    ...base, status: r.status, answer: r.answer, latencyMs: r.latencyMs, ...score, judge, judgeError,
    cited: r.sources.map((s) => ({ videoKey: ctx.keyOfVideo.get(s.videoId) || null, videoTitle: s.videoTitle, startSec: s.startSec, endSec: s.endSec, text: snippet(s.text, 120) })),
    top3: r.scored.slice(0, 3).map((s) => ({ videoKey: ctx.keyOfVideo.get(s.videoId) || null, startSec: s.startSec, cos: s.cos, lexical: s.lexical, rank: s.rank, text: snippet(s.text, 60) })),
  };
}

async function step(runId, index) {
  const db = getDb();
  const run = db.evalRuns.findById(runId);
  if (!run || run.status !== 'running') return;
  try {
    const { courses, keyOfVideo } = demoCatalog();
    const onWait = (ms) => db.evalRuns.update(runId, { progress: { done: run.items.length, total: bank.length, waitingUntil: new Date(Date.now() + ms).toISOString() } });
    const ctx = { courses, keyOfVideo, useJudge: run.settings.judge, refs: {}, onWait };
    const item = await runItem(bank[index], ctx);
    const items = [...run.items, item];
    const done = index + 1 >= bank.length;
    db.evalRuns.update(runId, {
      items,
      progress: { done: items.length, total: bank.length },
      ...(done ? { status: 'completed', finishedAt: new Date().toISOString(), summary: summarize(items) } : {}),
    });
    if (!done) setTimeout(() => step(runId, index + 1), 0);
  } catch (err) {
    db.evalRuns.update(runId, {
      status: 'failed', finishedAt: new Date().toISOString(), error: String(err.message || err).slice(0, 300),
      summary: run.items.length ? summarize(run.items) : null,
    });
  }
}

function listRuns({ limit = 20 } = {}) {
  return getDb().evalRuns.scan(() => true)
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
    .slice(0, limit)
    .map((r) => present(r, { withItems: false }));
}

function getRun(id) {
  const run = getDb().evalRuns.findById(id);
  if (!run) throw E.notFound('EVAL_RUN_NOT_FOUND', '找不到這次評測');
  return present(run);
}

/** 伺服器重啟時，把中斷的評測標成失敗（否則會一直顯示執行中） */
function recoverInterrupted() {
  const db = getDb();
  for (const r of db.evalRuns.scan({ status: 'running' })) {
    db.evalRuns.update(r._id, { status: 'failed', finishedAt: new Date().toISOString(), error: '伺服器重新啟動，評測中斷' });
  }
}

module.exports = { startRun, listRuns, getRun, recoverInterrupted, demoCatalog, withQuotaWait };
