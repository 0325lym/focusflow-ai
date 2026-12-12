'use strict';
/**
 * 回答生成（answerGeneration.service）。
 * - gemini：把檢索到的片段（最多 15 個）編號送入提示詞，要求只依片段回答並以 [n] 標註引用。
 * - template：本機模板回答（不呼叫外部服務），以關鍵詞比對挑出真正談到主題的句子組成摘要。
 * 規則（表 7-2-5 2026-08-30）：只有在所有片段都沒有提到問題主題時，才回覆固定的「片段不足」文字。
 */
const config = require('../config');
const gemini = require('./gemini.client');
const { keyTerms, termOverlap, splitSentences, truncate } = require('../utils/text');
const { formatSec } = require('../utils/time');

const NO_ANSWER = config.qa.noAnswerText;

function isNoAnswerReply(text) {
  const t = String(text || '').replace(/\s+/g, '');
  return !t || t.includes(NO_ANSWER.replace(/\s+/g, '')) || /^(NO_ANSWER|資料不足)/.test(t);
}

function providerName() {
  return config.ai.useGeminiAnswer ? `gemini:${config.ai.geminiAnswerModel}` : TEMPLATE_PROVIDER;
}

function segLabel(seg) {
  return `《${seg.videoTitle || '影片'}》${formatSec(seg.startSec)}–${formatSec(seg.endSec)}`;
}

/** 網頁與 LINE 都以純文字顯示回答：移除模型偶爾仍會輸出的 Markdown 標記 */
function stripMarkdown(text) {
  return String(text || '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^(\s*)[*-]\s+/gm, '$1・')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function generateWithGemini({ question, segments, history }) {
  const ctx = segments.map((s, i) => `[${i + 1}] ${segLabel(s)}：${s.text}`).join('\n');
  const hist = (history || []).map((h) => `${h.role === 'user' ? '學生' : '助教'}：${truncate(h.content, 300)}`).join('\n');
  const system = [
    '你是 FocusFlow 課程 AI 助教，只能依據「課程片段」回答學生的問題，使用台灣繁體中文。',
    '規則：',
    '1. 回答內容必須來自課程片段，不得加入片段以外的知識或虛構內容。',
    '2. 每個重點後以 [編號] 標註所依據的片段，例如 [1][3]。',
    '3. 片段只談到部分內容時，就現有內容回答並說明涵蓋範圍。',
    `4. 只有在所有片段都完全沒有提到問題主題時，才只回覆：「${NO_ANSWER}」`,
    '5. 回答精簡，以 3～6 個重點或 2～4 段為原則。',
    '6. 只輸出純文字，不要使用 Markdown 符號（例如 **、#、`）；需要條列時每行用「1.」「2.」或「・」開頭。',
  ].join('\n');
  const prompt = `${hist ? `近期對話：\n${hist}\n\n` : ''}課程片段：\n${ctx}\n\n學生問題：${question}`;
  const { text, tokens } = await gemini.generate({ system, prompt, temperature: 0.2 });
  const answer = stripMarkdown(text);
  if (isNoAnswerReply(answer)) return { status: 'no_match', answer: NO_ANSWER, used: [], tokens };
  const cited = new Set();
  for (const m of answer.matchAll(/\[(\d{1,2})\]/g)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= segments.length) cited.add(n - 1);
  }
  const used = cited.size ? [...cited].sort((a, b) => a - b) : segments.slice(0, 3).map((_, i) => i);
  // 引用編號改寫為來源序號，與前端引用卡片一致
  const remap = new Map(used.map((idx, i) => [idx + 1, i + 1]));
  const rewritten = answer.replace(/\[(\d{1,2})\]/g, (all, n) => (remap.has(Number(n)) ? `[${remap.get(Number(n))}]` : ''));
  return { status: 'answered', answer: rewritten, used, tokens };
}

// 定義句（「是指」「叫做」…）優先；開場白（「這一講我們介紹…」）只在沒有更好的句子時才用
const DEFINITION_RE = /(是指|指的是|稱為|叫做|也就是|意思是)/;
const INTRO_RE = /^(這一講|這堂課|今天|最後一講|接下來|上一講|下一講|本講)/;
function sentenceBias(sen) {
  return (DEFINITION_RE.test(sen) ? 0.5 : 0) - (INTRO_RE.test(sen) ? 0.75 : 0);
}

/** 片段中最能回答問題的句子（命中詞數＋定義句加分－開場白扣分），依分數排序 */
function rankSentences(terms, text) {
  return splitSentences(text)
    .map((sen, idx) => { const hit = termOverlap(terms, sen); return { sen, idx, o: hit ? Math.max(0.1, hit + sentenceBias(sen)) : 0 }; })
    .sort((a, b) => (b.o - a.o) || (a.idx - b.idx));
}

const TEMPLATE_PROVIDER = 'template:focusflow-extractive-v1';

function generateWithTemplate({ question, retrievalQuery, segments, fallback = false }) {
  const terms = keyTerms(retrievalQuery || question);
  if (!terms.length) return { status: 'no_match', answer: NO_ANSWER, used: [], tokens: 0 };
  const scored = segments.map((s, i) => ({ i, s, overlap: termOverlap(terms, s.text), score: s.score || 0 }))
    .filter((x) => x.overlap > 0)
    .sort((a, b) => (b.overlap - a.overlap) || (b.score - a.score));
  // 問題含 3 個以上關鍵詞時，片段至少要命中 2 個才算談到主題（避免只因單一常見詞被當成相關）
  const need = terms.length >= 3 ? 2 : 1;
  // 明顯比最佳片段弱的（命中詞數不到最佳的 70%）不列入，避免「人臉偵測」的回答混進只命中「偵測」的片段
  const top = scored.length ? scored[0].overlap : 0;
  let strong = scored.filter((x) => x.overlap >= Math.max(need, Math.ceil(top * 0.7)))
    .map((x) => ({ ...x, ranked: rankSentences(terms, x.s.text) }));
  if (!strong.length) return { status: 'no_match', answer: NO_ANSWER, used: [], tokens: 0 };
  // 只有開場白提到主題的片段（如「這一講我們介紹…二值化」），在有其他片段可用時略過
  const isIntroOnly = (x) => INTRO_RE.test(x.ranked[0]?.sen || '');
  if (strong.some((x) => !isIntroOnly(x))) strong = strong.filter((x) => !isIntroOnly(x));
  // 依相關度排序；相關度相同時依影片與時間先後，讓重點照課堂順序呈現
  const picked = strong.slice(0, 4).sort((a, b) => (b.overlap - a.overlap)
    || (a.s.videoTitle || '').localeCompare(b.s.videoTitle || '') || a.s.startSec - b.s.startSec);
  const lines = picked.map((x, k) => {
    const best = x.ranked
      .filter((y, idx) => y.o > 0 || idx === 0)
      .slice(0, 2)
      .map((y) => y.sen)
      .join('');
    return `${k + 1}. ${truncate(best || x.s.text, 160)} [${k + 1}]`;
  });
  const covered = terms.filter((t) => picked.some((x) => x.s.text.toLowerCase().includes(t)));
  const partial = covered.length < terms.length && terms.length > 2;
  const answer = [
    fallback ? 'AI 服務目前忙碌，先直接摘錄課程影片中的相關內容：' : '根據課程影片中的講解，整理相關重點如下：',
    '',
    ...lines,
    '',
    partial ? '※ 課程片段只涵蓋問題的部分內容，以上為片段中有提到的部分。' : '想確認完整脈絡，可點選下方參考片段回到影片對應時間點。',
  ].join('\n');
  return { status: 'answered', answer, used: picked.map((x) => x.i), tokens: 0 };
}

/** AI 服務本身的問題（額度、忙碌、逾時、連不上），不是使用者輸入的問題 */
const isProviderError = (err) => err?.code === 'AI_QUOTA_EXCEEDED' || err?.code === 'AI_PROVIDER_ERROR';

/**
 * allowFallback：AI 服務失敗時改用本機模板回答（學生提問用；評測不用，否則分數不可信）。
 * providerDown：前一步已經確定連不上，不必再等一次逾時。
 * @returns {Promise<{status:'answered'|'no_match', answer:string, used:number[], tokens:number, fallback?:boolean}>}
 */
async function generateAnswer({ question, retrievalQuery, segments, history, allowFallback = false, providerDown = false }) {
  if (!segments.length) return { status: 'no_match', answer: NO_ANSWER, used: [], tokens: 0 };
  if (config.ai.useGeminiAnswer) {
    const template = () => ({ ...generateWithTemplate({ question, retrievalQuery, segments, fallback: true }), fallback: true });
    if (allowFallback && providerDown) return template();
    try {
      return await generateWithGemini({ question, segments, history });
    } catch (err) {
      if (!allowFallback || !isProviderError(err)) throw err;
      console.warn(`[qa] ${err.message}；這題改用課程片段摘錄`);
      return template();
    }
  }
  return generateWithTemplate({ question, retrievalQuery, segments, history });
}

module.exports = { generateAnswer, isProviderError, TEMPLATE_PROVIDER, isNoAnswerReply, providerName, stripMarkdown, DEFINITION_RE, INTRO_RE, NO_ANSWER };
