'use strict';
/**
 * 短影音腳本（UC-08、FR-21、圖 7-4-7）：學習飛輪
 * ① 自動選題：彙整學生提問（排除查無依據），合併同義問題，依提問人數/次數排序，排除已處理主題
 * ② 證據凍結：檢索相關片段並補入鄰接片段，複製為固定快照（E1、E2…）
 * ③ 腳本生成：敘事設定 + 八個段落（口白、字幕、畫面建議）+ 視覺隱喻；驗證引用只落在凍結證據內
 * ④ 教師要求修改（retrieval / narrative）、重新生成新版本、放棄主題；approved 只由成品上架觸發
 */
const config = require('../config');
const { getDb, isValidId } = require('../db');
const { E, AppError } = require('../utils/errors');
const { normalizeQuestion, keyTerms, termOverlap, splitSentences, truncate, containsSimplified, charLength } = require('../utils/text');
const { cosineSimilarity } = require('../utils/vectorSimilarity');
const { formatSec } = require('../utils/time');
const access = require('./courseAccess.service');
const embedding = require('./embedding.service');
const qa = require('./qa.service');
const gemini = require('./gemini.client');

const STATUSES = ['evidence_ready', 'generated', 'changes_requested', 'approved', 'dismissed'];
const ALLOWED_TRANSITIONS = {
  evidence_ready: ['generated', 'dismissed'],
  generated: ['changes_requested', 'approved', 'dismissed'],
  changes_requested: ['generated', 'approved', 'dismissed'],
  approved: ['changes_requested'],
  dismissed: [],
};
const BEAT_ROLES = [
  { role: 'hook', label: '開場提問' },
  { role: 'context', label: '情境鋪陳' },
  { role: 'concept', label: '核心觀念' },
  { role: 'example', label: '課堂例子' },
  { role: 'turn', label: '轉折與迷思' },
  { role: 'deepen', label: '延伸說明' },
  { role: 'recap', label: '重點回顧' },
  { role: 'cta', label: '回到原影片' },
];

function assertFeature() {
  if (!config.features.shortScripts) throw E.notFound('ROUTE_NOT_FOUND', '找不到 API');
}

function transition(script, to) {
  if (!(ALLOWED_TRANSITIONS[script.status] || []).includes(to)) {
    throw E.conflict('SHORT_SCRIPT_STATE_INVALID', `腳本目前狀態為 ${script.status}，不可轉換為 ${to}`);
  }
}

function getScript(user, scriptId) {
  assertFeature();
  if (!isValidId(scriptId)) throw E.badRequest('INVALID_ID', '腳本識別碼格式錯誤');
  const s = getDb().shortScripts.findById(scriptId);
  if (!s || s.courseDeleted) throw E.notFound('SHORT_SCRIPT_NOT_FOUND', '找不到腳本');
  access.assertCanManageCourse(user, s.courseId);
  return s;
}

// ---------------- ① 候選主題 ----------------
function buildCandidates(courseId) {
  const db = getDb();
  const ctr = embedding.contract();
  const qs = db.questions.find((q) => q.courseId === courseId && q.askerRole === 'student' && q.status === 'answered'
    // 追問（依前文改寫過檢索句）脫離對話就看不懂，不列為主題
    && (!q.retrievalQuery || q.retrievalQuery === q.question), { sort: { createdAt: 1 } });
  const clusters = [];
  for (const q of qs) {
    const norm = q.normalizedQuestion || normalizeQuestion(q.question);
    let target = clusters.find((c) => c.keys.has(norm));
    if (!target && q.embedding && q.embeddingModel === ctr.model) {
      let best = null; let bestSim = 0;
      for (const c of clusters) {
        if (!c.vec) continue;
        const sim = cosineSimilarity(q.embedding, c.vec);
        if (sim > bestSim) { bestSim = sim; best = c; }
      }
      if (best && bestSim >= 0.88) target = best;
    }
    if (!target) {
      target = { keys: new Set(), questions: [], askers: new Set(), texts: new Map(), vec: q.embeddingModel === ctr.model ? q.embedding : null, lastAskedAt: null };
      clusters.push(target);
    }
    target.keys.add(norm);
    target.questions.push(q._id);
    target.askers.add(q.userId);
    target.texts.set(q.question, (target.texts.get(q.question) || 0) + 1);
    target.lastAskedAt = q.createdAt;
  }
  const scripts = db.shortScripts.find({ courseId });
  const handled = new Set();
  for (const s of scripts) {
    handled.add(s.topicKey);
    for (const sq of s.sourceQuestions || []) handled.add(normalizeQuestion(sq.question));
  }
  return clusters
    .map((c) => {
      const sorted = [...c.texts.entries()].sort((a, b) => b[1] - a[1]);
      const topic = sorted[0][0];
      return {
        topic,
        topicKey: normalizeQuestion(topic),
        askCount: c.questions.length,
        uniqueAskerCount: c.askers.size,
        variants: sorted.map(([question, askCount]) => ({ question, askCount })),
        lastAskedAt: c.lastAskedAt,
        keys: [...c.keys],
      };
    })
    .filter((c) => c.askCount >= config.shorts.minAsks && !c.keys.some((k) => handled.has(k)))
    .sort((a, b) => (b.uniqueAskerCount - a.uniqueAskerCount) || (b.askCount - a.askCount) || (a.lastAskedAt < b.lastAskedAt ? 1 : -1))
    .slice(0, 20)
    .map((c, i) => ({ ...c, rank: i + 1 }));
}

function candidates(user, courseId) {
  assertFeature();
  access.assertCanManageCourse(user, courseId);
  return buildCandidates(courseId).map(({ keys, ...rest }) => rest);
}

// ---------------- ② 證據凍結 ----------------
async function freezeEvidence(course, topicText) {
  const qVec = await embedding.embedQuery(topicText);
  const { scored } = qa.retrieve(course, qVec, Math.max(config.shorts.evidenceTopK * 2, 10), topicText);
  const terms = keyTerms(topicText);
  const direct = scored.filter((s) => !terms.length || termOverlap(terms, s.text) > 0).slice(0, config.shorts.evidenceTopK);
  if (!direct.length) return null;
  const db = getDb();
  const picked = new Map();
  direct.forEach((s) => picked.set(s.segmentId, { ...s, expandedFrom: null }));
  // 前兩個直接命中補入鄰接片段（同影片前後各一段）
  for (const s of direct.slice(0, 2)) {
    const seg = db.segments.findById(s.segmentId);
    if (!seg) continue;
    for (const nb of db.segments.scan((x) => x.videoId === seg.videoId && Math.abs(x.order - seg.order) === 1)) {
      if (!picked.has(nb._id)) picked.set(nb._id, { segmentId: nb._id, videoId: nb.videoId, videoTitle: s.videoTitle, startSec: nb.startSec, endSec: nb.endSec, text: nb.text, expandedFrom: s.segmentId });
    }
  }
  if (picked.size < config.shorts.minEvidence) return null;
  const list = [...picked.values()].sort((a, b) => (a.videoTitle || '').localeCompare(b.videoTitle || '') || a.startSec - b.startSec);
  const codeOf = new Map(list.map((e, i) => [e.segmentId, `E${i + 1}`]));
  return list.map((e) => ({
    code: codeOf.get(e.segmentId), chunkId: e.segmentId, videoId: e.videoId, videoTitle: e.videoTitle,
    startSec: e.startSec, endSec: e.endSec, rawText: e.text, expandedFrom: e.expandedFrom ? codeOf.get(e.expandedFrom) : null,
  }));
}

async function create(user, courseId, { topicKey } = {}) {
  assertFeature();
  const course = access.assertCanManageCourse(user, courseId);
  const cands = buildCandidates(courseId);
  if (!cands.length) throw E.unprocessable('SHORT_TOPIC_NONE', '沒有可用的候選主題（需有學生提問且已得到課程內容回答的問題）');
  const cand = topicKey ? cands.find((c) => c.topicKey === topicKey || c.keys.includes(topicKey)) : cands[0];
  if (!cand) throw E.unprocessable('SHORT_TOPIC_NOT_FOUND', '找不到指定的候選主題，可能已被處理或不再符合條件');
  const evidence = await freezeEvidence(course, cand.variants.map((v) => v.question).slice(0, 3).join(' '));
  if (!evidence) throw E.unprocessable('SHORT_EVIDENCE_INSUFFICIENT', '檢索不到足夠的課程片段作為證據，無法建立腳本');
  const now = new Date().toISOString();
  return getDb().shortScripts.insert({
    courseId, topic: cand.topic, topicKey: cand.topicKey,
    sourceQuestions: cand.variants.map((v) => ({ question: v.question, askCount: v.askCount, uniqueAskerCount: 0 })),
    selectionReason: { rank: cand.rank, askCount: cand.askCount, uniqueAskerCount: cand.uniqueAskerCount, auto: !topicKey },
    evidence, evidenceFrozenAt: now, versions: [], status: 'evidence_ready', dismissReason: null, createdBy: user._id,
  });
}

// ---------------- ③ 腳本生成 ----------------
const TURN_RE = /但|不過|然而|注意|其實|反而|誤以為|不是/;
const EXAMPLE_RE = /例如|比如|像是|舉例|例子|好比/;

/**
 * 把凍結證據拆成句子池，依與主題的關鍵詞重疊度排序（直接命中片段加權），
 * 各段落依序取用「尚未用過」的句子，避免整支腳本重複同一句或引用與主題無關的開頭句。
 */
function sentencePicker(topic, evidence) {
  const terms = keyTerms(topic);
  const pool = [];
  evidence.forEach((ev, ei) => {
    splitSentences(ev.rawText).forEach((text, si) => {
      if (charLength(text) < 6) return;
      const overlap = terms.length ? termOverlap(terms, text) : 0;
      pool.push({ ev, text, score: overlap * 10 + (ev.expandedFrom ? 0 : 3) - si * 0.1 - ei * 0.01 });
    });
  });
  if (!pool.length) evidence.forEach((ev) => pool.push({ ev, text: ev.rawText, score: 0 }));
  const ranked = [...pool].sort((a, b) => b.score - a.score);
  const used = new Set();
  return (pred) => {
    const pick = ranked.find((p) => !used.has(p) && (!pred || pred(p)))
      || ranked.find((p) => !used.has(p))
      || ranked[0];
    used.add(pick);
    return { ev: pick.ev, text: truncate(pick.text, 60) };
  };
}

const PERSONAS = [
  { persona: '熱情的課堂助教', tone: '輕快、口語', audience: '修課學生（期中考前複習）' },
  { persona: '冷靜的解說員', tone: '清楚、條理分明', audience: '第一次接觸此主題的同學' },
  { persona: '好奇的學長姐', tone: '對話式、帶點幽默', audience: '覺得這個觀念卡關的同學' },
];

function subtitleOf(s) {
  const t = String(s).replace(/[，。！？、；：「」]/g, ' ').trim().split(/\s+/)[0] || s;
  return truncate(t, 16).replace('…', '');
}

function templateScript({ topic, evidence, versionNo, feedback }) {
  if (evidence.length < 3) {
    throw E.unprocessable('SHORT_SCRIPT_ARC_NOT_APPLICABLE', '證據片段不足以組成完整敘事（缺少轉折），不勉強生成；可改選其他主題或要求以檢索類回饋重新凍結證據');
  }
  const take = sentencePicker(topic, evidence);
  const persona = PERSONAS[(versionNo - 1) % PERSONAS.length];
  const first = take();
  const core = take();
  // 例子與轉折句須與主題相關（直接命中片段或含關鍵詞），否則改用下一句最相關的內容
  const turn = take((p) => TURN_RE.test(p.text) && p.score >= 3);
  const example = take((p) => EXAMPLE_RE.test(p.text) && p.score >= 3);
  const turnText = turn.text.replace(/^(但是?|不過|然而|要注意|注意)[，,：:]?s*/, '');
  const deepen = take();
  const anchor = first.ev;
  const beatsText = [
    { narration: `你也曾經問過「${truncate(topic, 24)}」嗎？用一分鐘帶你回到課堂重點！`, visual: '大字標題＋問號動畫，背景為課程封面', citations: [] },
    { narration: `老師在《${anchor.videoTitle}》${formatSec(anchor.startSec)} 開始講到這件事：${first.text}`, visual: '課堂錄影畫面截圖＋時間碼字卡', citations: [anchor.code] },
    { narration: `核心觀念是：${core.text}`, visual: '關鍵字逐一跳出的重點字卡', citations: [core.ev.code] },
    { narration: `${EXAMPLE_RE.test(example.text) ? '課堂上的例子' : '課堂上也提到'}：${example.text}`, visual: '以示意圖重現課堂例子', citations: [example.ev.code] },
    { narration: `${TURN_RE.test(turn.text) ? '但要注意' : '還有一點'}：${turnText}`, visual: '紅色警示框標出常見迷思', citations: [turn.ev.code] },
    { narration: `再往下延伸：${deepen.text}`, visual: '流程圖串起前後觀念', citations: [deepen.ev.code] },
    { narration: `重點回顧：${truncate(first.text, 30)}；${truncate(core.text, 30)}`, visual: '三點式重點清單', citations: [...new Set([anchor.code, core.ev.code])] },
    { narration: `想看完整講解？回到《${anchor.videoTitle}》${formatSec(anchor.startSec)}，或在 FocusFlow 直接提問！`, visual: '影片時間碼＋FocusFlow 提問畫面', citations: [anchor.code] },
  ];
  const beats = beatsText.map((b, i) => ({
    beatNo: i + 1,
    role: BEAT_ROLES[i].role,
    label: BEAT_ROLES[i].label,
    narration: b.narration,
    subtitle: subtitleOf(i === 0 ? truncate(topic, 14) : b.narration.replace(/^[^：:]+[：:]/, '')),
    visual: b.visual,
    citations: b.citations,
    durationSec: i === 0 || i === 7 ? 5 : 8,
  }));
  return {
    title: `一分鐘搞懂：${truncate(topic, 20)}`,
    hook: beats[0].narration,
    narrativeSettings: { ...persona, format: '9:16 直式', targetDurationSec: beats.reduce((n, b) => n + b.durationSec, 0), notes: feedback || null },
    beats,
    visualMetaphors: [
      { id: 'map', title: '地圖導航', description: `把「${truncate(topic, 12)}」比喻成地圖上的路線，每個觀念是一個路標` },
      { id: 'kitchen', title: '廚房料理', description: '把步驟比喻成料理流程：備料、烹調、擺盤，對應課堂中的觀念順序' },
      { id: 'game', title: '闖關遊戲', description: '把每個重點做成關卡，答對迷思題才能進入下一關' },
    ],
    selectedMetaphorId: null,
    disclosure: '影片若含 AI 生成畫面或數位分身，須加上全片常駐的 AI 標示',
    generator: 'template:focusflow-shorts-v1',
  };
}

async function geminiScript({ topic, evidence, versionNo, feedback, feedbackType }) {
  const ev = evidence.map((x) => `${x.code}《${x.videoTitle}》${formatSec(x.startSec)}–${formatSec(x.endSec)}：${x.rawText}`).join('\n');
  const system = [
    '你是教學短影音編劇，只能使用提供的「凍結證據」內容，使用台灣繁體中文。',
    '輸出 JSON：{"title","hook","narrativeSettings":{"persona","tone","audience","format","targetDurationSec"},',
    '"beats":[8 個 {"beatNo","role","label","narration","subtitle","visual","citations":["E1"],"durationSec"}],',
    '"visualMetaphors":[3 個 {"id","title","description"}]}',
    '規則：beats 恰好 8 段，依序為 開場提問、情境鋪陳、核心觀念、課堂例子、轉折與迷思、延伸說明、重點回顧、回到原影片；',
    '第 2～8 段 citations 至少一個且只能使用證據編號；subtitle 不超過 16 字；不可出現簡體字。',
    '「轉折與迷思」段可以使用證據中的注意事項、常見誤解、限制、例外或前後對比（例如「要注意…」「但是…」「不一定…」）。',
    '只有證據完全沒有任何可對比或提醒的內容、連一段轉折都寫不出來時，才只輸出 {"arcNotApplicable":true}。',
  ].join('\n');
  const prompt = `主題：${topic}\n版本：${versionNo}${feedback ? `\n教師回饋（${feedbackType}）：${feedback}` : ''}\n\n凍結證據：\n${ev}`;
  const { text } = await gemini.generate({ system, prompt, json: true, temperature: 0.6 });
  let parsed;
  // 模型偶爾會包上 ```json 區塊或前後多一句話：取第一個 { 到最後一個 } 再解析
  const body = String(text || '').replace(/```(?:json)?/gi, '');
  const from = body.indexOf('{');
  const to = body.lastIndexOf('}');
  try { parsed = JSON.parse(from >= 0 && to > from ? body.slice(from, to + 1) : body); } catch { throw new AppError(502, 'SHORT_SCRIPT_PARSE_FAILED', '腳本格式無法解析'); }
  if (parsed.arcNotApplicable) throw E.unprocessable('SHORT_SCRIPT_ARC_NOT_APPLICABLE', '證據中缺少可作為轉折的內容，不適用此敘事結構');
  return { ...parsed, selectedMetaphorId: null, disclosure: '影片若含 AI 生成畫面或數位分身，須加上全片常駐的 AI 標示', generator: `gemini:${config.ai.geminiAnswerModel}` };
}

function validatePayload(payload, evidence) {
  const codes = new Set(evidence.map((e) => e.code));
  const problems = [];
  if (!payload || !Array.isArray(payload.beats) || payload.beats.length !== 8) problems.push('段落數必須為 8');
  else {
    payload.beats.forEach((b, i) => {
      const cites = Array.isArray(b.citations) ? b.citations : [];
      if (i > 0 && !cites.length) problems.push(`第 ${i + 1} 段缺少引用`);
      for (const c of cites) if (!codes.has(c)) problems.push(`第 ${i + 1} 段引用了證據外的片段 ${c}`);
      if (charLength(b.subtitle) > 20) problems.push(`第 ${i + 1} 段字幕過長`);
      if (containsSimplified(`${b.narration}${b.subtitle}`)) problems.push(`第 ${i + 1} 段含簡體字`);
    });
  }
  return problems;
}

async function produce(script, { feedback = null, feedbackType = null } = {}) {
  const versionNo = (script.versions?.length || 0) + 1;
  const useGemini = config.ai.useGeminiAnswer;
  let lastProblems = [];
  for (let attempt = 0; attempt <= config.shorts.generationRetries; attempt += 1) {
    const payload = useGemini
      ? await geminiScript({ topic: script.topic, evidence: script.evidence, versionNo, feedback, feedbackType })
      : templateScript({ topic: script.topic, evidence: script.evidence, versionNo, feedback });
    lastProblems = validatePayload(payload, script.evidence);
    if (!lastProblems.length) return { versionNo, payload, attempts: attempt + 1 };
    if (!useGemini) break;
  }
  throw E.unprocessable('SHORT_SCRIPT_VALIDATION_FAILED', `腳本驗證未通過：${lastProblems.slice(0, 3).join('；')}`, { problems: lastProblems });
}

async function generate(user, scriptId) {
  const script = getScript(user, scriptId);
  transition(script, 'generated');
  if (script.status !== 'evidence_ready') throw E.conflict('SHORT_SCRIPT_STATE_INVALID', '只有「證據已凍結，待生成」的腳本可以生成');
  const { versionNo, payload } = await produce(script);
  return getDb().shortScripts.update(scriptId, (d) => {
    d.versions.push({ versionNo, payload, generatedAt: new Date().toISOString(), feedback: null, feedbackType: null, reviewedBy: null, reviewedAt: null, evidenceFrozenAt: d.evidenceFrozenAt, rejectedAsAsset: false });
    d.status = 'generated';
  });
}

function requestChanges(user, scriptId, { feedbackType, feedback }, { fromAsset = false } = {}) {
  const script = fromAsset ? getDb().shortScripts.findById(scriptId) : getScript(user, scriptId);
  if (!['retrieval', 'narrative'].includes(feedbackType)) throw E.badRequest('SHORT_FEEDBACK_TYPE_INVALID', '請選擇回饋類型（檢索或敘事）');
  const fb = String(feedback || '').trim();
  if (!fb) throw E.badRequest('SHORT_FEEDBACK_REQUIRED', '要求修改時必須填寫回饋');
  transition(script, 'changes_requested');
  return getDb().shortScripts.update(scriptId, (d) => {
    const v = d.versions[d.versions.length - 1];
    if (v) Object.assign(v, { feedback: fb.slice(0, 1000), feedbackType, reviewedBy: user._id, reviewedAt: new Date().toISOString(), rejectedAsAsset: !!fromAsset });
    d.status = 'changes_requested';
  });
}

/** 依回饋重新生成：retrieval 先重新凍結證據，narrative 沿用原證據改寫 */
async function regenerate(user, scriptId) {
  const script = getScript(user, scriptId);
  if (script.status !== 'changes_requested') throw E.conflict('SHORT_SCRIPT_STATE_INVALID', '只有「要求修改」狀態的腳本可以重新生成');
  const last = script.versions[script.versions.length - 1];
  let working = script;
  if (last?.feedbackType === 'retrieval') {
    const course = access.getCourseOr404(script.courseId);
    const evidence = await freezeEvidence(course, `${script.topic} ${last.feedback || ''}`);
    if (!evidence) throw E.unprocessable('SHORT_EVIDENCE_INSUFFICIENT', '依回饋重新檢索後證據仍不足，請調整回饋或放棄主題');
    working = getDb().shortScripts.update(scriptId, { evidence, evidenceFrozenAt: new Date().toISOString() });
  }
  const { versionNo, payload } = await produce(working, { feedback: last?.feedback, feedbackType: last?.feedbackType });
  return getDb().shortScripts.update(scriptId, (d) => {
    d.versions.push({ versionNo, payload, generatedAt: new Date().toISOString(), feedback: null, feedbackType: null, reviewedBy: null, reviewedAt: null, evidenceFrozenAt: d.evidenceFrozenAt, rejectedAsAsset: false });
    d.status = 'generated';
  });
}

function dismiss(user, scriptId, { reason }) {
  const script = getScript(user, scriptId);
  transition(script, 'dismissed');
  const r = String(reason || '').trim();
  if (!r) throw E.badRequest('SHORT_DISMISS_REASON_REQUIRED', '請填寫放棄原因');
  return getDb().shortScripts.update(scriptId, { status: 'dismissed', dismissReason: r.slice(0, 500), dismissedBy: user._id, dismissedAt: new Date().toISOString() });
}

function selectMetaphor(user, scriptId, { versionNo, metaphorId }) {
  const script = getScript(user, scriptId);
  const v = script.versions.find((x) => x.versionNo === Number(versionNo));
  if (!v) throw E.notFound('SHORT_SCRIPT_VERSION_NOT_FOUND', '找不到腳本版本');
  if (metaphorId !== null && !(v.payload.visualMetaphors || []).some((m) => m.id === metaphorId)) throw E.badRequest('SHORT_METAPHOR_INVALID', '找不到此視覺隱喻');
  return getDb().shortScripts.update(scriptId, (d) => {
    d.versions.find((x) => x.versionNo === Number(versionNo)).payload.selectedMetaphorId = metaphorId;
  });
}

/** 成品上架時由系統把腳本標為 approved（教師審核介面沒有「核准」選項） */
function markApprovedBySystem(scriptId) {
  const db = getDb();
  const s = db.shortScripts.findById(scriptId);
  if (!s || s.status === 'approved') return s;
  if (!ALLOWED_TRANSITIONS[s.status].includes('approved')) return s;
  return db.shortScripts.update(scriptId, { status: 'approved', approvedAt: new Date().toISOString() });
}

function list(user, courseId) {
  assertFeature();
  access.assertCanManageCourse(user, courseId);
  const db = getDb();
  return db.shortScripts.find((s) => s.courseId === courseId && !s.courseDeleted, { sort: { createdAt: -1 } }).map((s) => ({
    _id: s._id, topic: s.topic, status: s.status, versionCount: s.versions.length, evidenceCount: s.evidence.length,
    askCount: s.selectionReason?.askCount || 0, uniqueAskerCount: s.selectionReason?.uniqueAskerCount || 0,
    assetCount: db.shortAssets.count((a) => a.sourceScriptId === s._id), createdAt: s.createdAt, updatedAt: s.updatedAt,
  }));
}

function detail(user, scriptId) {
  const s = getScript(user, scriptId);
  const db = getDb();
  const creator = db.users.findById(s.createdBy);
  return { ...s, createdByName: creator?.name || null, courseTitle: db.courses.findById(s.courseId)?.title || null };
}

module.exports = {
  STATUSES, ALLOWED_TRANSITIONS, assertFeature, candidates, create, generate, requestChanges, regenerate, dismiss,
  selectMetaphor, markApprovedBySystem, list, detail, getScript, validatePayload, buildCandidates,
};
