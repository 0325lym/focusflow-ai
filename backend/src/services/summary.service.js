'use strict';
/**
 * 影片重點摘要：每支影片 3～5 個重點，各附時間點。
 * - 有 Gemini 時請模型整理；格式不符或呼叫失敗就改用擷取式。
 * - 擷取式：依時間把片段分組，每組用 TF-IDF 挑最具代表性的片段，再挑其中最好的一句（略過開場白）。
 * 結果快取在影片的 summary 欄位；片段數改變（重新處理）時重算，publishSegments 也會清除。
 */
const config = require('../config');
const { getDb, isValidId } = require('../db');
const { E } = require('../utils/errors');
const { keyTerms, truncate, splitSentences } = require('../utils/text');
const access = require('./courseAccess.service');
const gemini = require('./gemini.client');
const { DEFINITION_RE, INTRO_RE, stripMarkdown } = require('./answerGeneration.service');

const MIN_POINTS = 3;
const MAX_POINTS = 5;
const MAX_TEXT = 60;
const MAX_TITLE = 12;
// 設定了 Gemini 但這次失敗（或快取是沒有金鑰時產生的擷取式）：先用擷取式，過了這段時間再試一次 Gemini
const GEMINI_RETRY_MS = 10 * 60 * 1000;
const EXAMPLE_RE = /^(例如|比如|譬如|像是|舉例|舉個例子|最常見的例子)/;

function pointCount(n) {
  if (n < MIN_POINTS) return n;
  return Math.min(MAX_POINTS, Math.max(MIN_POINTS, Math.round(n / 2)));
}

/** @param {{ startSec: number, endSec: number, text: string }[]} segments */
function extractiveSummary(segments) {
  const segs = [...(segments || [])].sort((a, b) => a.startSec - b.startSec);
  const n = pointCount(segs.length);
  if (!n) return [];
  const termsOf = segs.map((s) => keyTerms(s.text));
  const df = new Map();
  for (const terms of termsOf) for (const w of new Set(terms)) df.set(w, (df.get(w) || 0) + 1);
  // TF-IDF：只在少數片段出現的詞權重高，用詞數開根號正規化，避免長片段或長句子永遠勝出
  const tfidf = (terms) => (terms.length
    ? terms.reduce((sum, w) => sum + Math.log(1 + segs.length / (df.get(w) || 1)), 0) / Math.sqrt(terms.length)
    : 0);
  const segScore = termsOf.map(tfidf);
  // 句子：開場白不選；定義句（「是指」「也就是」…）加分、舉例句扣分；其餘看句中的詞在整支影片出現得多廣（越核心的觀念分數越高）
  const centrality = (terms) => (terms.length
    ? terms.reduce((sum, w) => sum + Math.log(1 + (df.get(w) || 0)), 0) / Math.sqrt(terms.length)
    : 0);
  const sentenceScore = (sen) => (INTRO_RE.test(sen) ? -100 : 0) + (DEFINITION_RE.test(sen) ? 1 : 0)
    - (EXAMPLE_RE.test(sen) ? 1 : 0) + centrality(keyTerms(sen));
  const points = [];
  for (let g = 0; g < n; g += 1) {
    const from = Math.floor((g * segs.length) / n);
    const to = Math.floor(((g + 1) * segs.length) / n);
    let best = from;
    for (let i = from; i < to; i += 1) if (segScore[i] > segScore[best]) best = i;
    const seg = segs[best];
    const sentences = splitSentences(seg.text);
    const sentence = sentences.length
      ? sentences.reduce((a, b) => (sentenceScore(b) > sentenceScore(a) ? b : a))
      : seg.text;
    points.push({ title: '', text: truncate(sentence.trim(), MAX_TEXT - 1), startSec: seg.startSec, endSec: seg.endSec });
  }
  return points;
}

async function geminiSummary(segments) {
  const want = pointCount(segments.length);
  const system = [
    '你是課程助教，請依「課程片段」整理這支影片的重點，使用台灣繁體中文。',
    `整理 ${want} 個重點，依影片時間先後排列，只能使用片段中的內容。`,
    `只輸出 JSON 陣列：[{"title","text","startSec"}]。title 不超過 ${MAX_TITLE} 字，text 不超過 ${MAX_TEXT} 字，`,
    'startSec 必須是下列某個片段開頭的秒數（方括號中的數字）。不要使用 Markdown。',
  ].join('\n');
  const prompt = segments.map((s) => `[${s.startSec}] ${s.text}`).join('\n');
  const { text } = await gemini.generate({ system, prompt, json: true, temperature: 0.2 });
  const body = String(text || '').replace(/```(?:json)?/gi, '');
  const parsed = JSON.parse(body.slice(body.indexOf('['), body.lastIndexOf(']') + 1));
  const byStart = new Map(segments.map((s) => [Number(s.startSec), s]));
  if (!Array.isArray(parsed) || parsed.length !== want) throw new Error('重點數量不符');
  const points = parsed.map((p) => {
    const seg = byStart.get(Number(p.startSec));
    const t = stripMarkdown(p.text);
    if (!seg || !t) throw new Error('重點時間或內容無效');
    return { title: truncate(stripMarkdown(p.title), MAX_TITLE), text: truncate(t, MAX_TEXT - 1), startSec: seg.startSec, endSec: seg.endSec };
  });
  return points.sort((a, b) => a.startSec - b.startSec);
}

async function buildSummary(segments) {
  if (config.ai.useGeminiAnswer && segments.length) {
    try {
      return { points: await geminiSummary(segments), provider: `gemini:${config.ai.geminiAnswerModel}` };
    } catch (err) {
      console.warn('[summary] Gemini 摘要失敗，改用擷取式：', err.message);
    }
  }
  return { points: extractiveSummary(segments), provider: 'extractive' };
}

function reusable(cached, segmentCount) {
  if (!cached || cached.segmentCount !== segmentCount) return false;
  if (!config.ai.useGeminiAnswer || String(cached.provider).startsWith('gemini:')) return true;
  return !!cached.retryAt && Date.parse(cached.retryAt) > Date.now();
}

async function summaryFor(user, courseId, videoId) {
  const course = access.assertCanReadCourse(user, courseId);
  if (!isValidId(videoId) || !(course.videoIds || []).includes(videoId)) throw E.forbidden('VIDEO_NOT_IN_COURSE', '影片不屬於此課程');
  const db = getDb();
  const segments = db.segments.find({ videoId }, { sort: { order: 1 } });
  const cached = db.videos.findById(videoId)?.summary;
  if (reusable(cached, segments.length)) {
    return { points: cached.points, provider: cached.provider, generatedAt: cached.generatedAt };
  }
  const { points, provider } = await buildSummary(segments);
  const summary = { points, provider, segmentCount: segments.length, generatedAt: new Date().toISOString(), retryAt: null };
  if (config.ai.useGeminiAnswer && provider === 'extractive') summary.retryAt = new Date(Date.now() + GEMINI_RETRY_MS).toISOString();
  db.videos.update(videoId, { summary });
  return { points, provider, generatedAt: summary.generatedAt };
}

module.exports = { extractiveSummary, summaryFor };
