'use strict';
/** 現場掃 QR code 的訪客：免註冊、每人各自的帳號與額度；AI 服務忙碌時仍然有回答 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let s;
let config;
test.before(async () => { s = await startServer(); config = require('../src/config'); });
test.after(async () => { await s?.close(); });

const api = async (path, { method = 'GET', token, body } = {}) => {
  const r = await fetch(`${s.origin}/api/v1${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: await r.json() };
};
const newGuest = async () => (await api('/auth/guest', { method: 'POST' })).json.data;
const ask = async (guest, question) => {
  const conv = (await api('/conversations', { method: 'POST', token: guest.token, body: { courseId: guest.courseId } })).json.data;
  return (await api(`/conversations/${conv._id}/messages`, { method: 'POST', token: guest.token, body: { content: question } })).json.data;
};

/** 只攔截往 Gemini 的請求，其他照常送出 */
async function withGemini(status, body, settings, fn) {
  const original = globalThis.fetch;
  const before = { ...config.ai };
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) return original(url, init);
    calls += 1;
    return new Response(JSON.stringify(body), { status });
  };
  Object.assign(config.ai, settings);
  try { return await fn(() => calls); } finally { globalThis.fetch = original; Object.assign(config.ai, before); }
}
const QUOTA = { error: { code: 429, message: 'quota', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } };

test('訪客不用註冊就能進入示範課程提問，額度各算各的', async () => {
  const meta = (await api('/meta')).json.data;
  assert.equal(meta.features.guestLogin, true);

  const r = await api('/auth/guest', { method: 'POST' });
  assert.equal(r.status, 201);
  const a = r.json.data;
  assert.equal(a.user.role, 'student');
  assert.match(a.user.name, /^訪客 /);
  assert.equal(a.user.isGuest, true);

  const courses = (await api('/courses', { token: a.token })).json.data;
  const list = Array.isArray(courses) ? courses : courses.items;
  assert.equal(list.length, 2, '兩門已發布的示範課程');
  assert.ok(list.some((c) => c._id === a.courseId));

  const reply = await ask(a, '什麼是監督式學習？');
  assert.equal(reply.assistantMessage.questionStatus, 'answered');
  assert.equal(reply.quota.remaining, config.qa.dailyAskLimit - 1);

  const b = await newGuest();
  assert.notEqual(b.user._id, a.user._id);
  assert.equal((await ask(b, '什麼是監督式學習？')).quota.remaining, config.qa.dailyAskLimit - 1, '不受另一位訪客影響');
});

test('訪客看不到老師自己建立的課程', async () => {
  const { getDb } = require('../src/db');
  const db = getDb();
  const teacher = db.users.findOne({ role: 'teacher' });
  const own = db.courses.insert({ title: '老師自己的課', description: '', status: 'published', teacherId: teacher._id, videoIds: [] });
  const g = await newGuest();
  assert.equal(db.enrollments.findOne({ studentId: g.user._id, courseId: own._id }), null);
  db.courses.delete(own._id);
});

test('訪客帳號沒有密碼可以登入；每天的數量有上限；關閉示範功能時不提供', async () => {
  const g = await newGuest();
  for (const password of ['', '!', 'Student1234']) {
    const r = await api('/auth/login', { method: 'POST', body: { email: g.user.email, password, role: 'student' } });
    assert.notEqual(r.status, 200);
  }
  const limit = config.auth.guestDailyLimit;
  config.auth.guestDailyLimit = 1;
  try {
    const r = await api('/auth/guest', { method: 'POST' });
    assert.equal(r.status, 429);
    assert.equal(r.json.error.code, 'GUEST_LIMIT_REACHED');
  } finally { config.auth.guestDailyLimit = limit; }

  config.features.guestLogin = false;
  try {
    assert.equal((await api('/auth/guest', { method: 'POST' })).status, 404);
    assert.equal((await api('/meta')).json.data.features.guestLogin, false);
  } finally { config.features.guestLogin = true; }
});

test('Gemini 額度用完：改用課程片段摘錄，仍附出處並說明原因，而且不存進 FAQ 快取', async () => {
  const { getDb } = require('../src/db');
  const g = await newGuest();
  const faqs = getDb().faqs.count();
  await withGemini(429, QUOTA, { useGeminiAnswer: true, geminiApiKey: 'test' }, async (calls) => {
    const r = await ask(g, '強化學習是怎麼學的？');
    assert.equal(calls(), 1);
    assert.equal(r.userMessage.status, 'done');
    assert.equal(r.assistantMessage.questionStatus, 'answered');
    assert.ok(r.assistantMessage.sources.length > 0);
    assert.match(r.assistantMessage.content, /AI 服務目前忙碌/);
    const rec = getDb().questions.findById(r.assistantMessage.questionId);
    assert.match(rec.provider, /^template:/, '紀錄實際使用的回答方式');
  });
  assert.equal(getDb().faqs.count(), faqs, '備援回答不留給之後的人');
});

test('連問題向量都拿不到：只用關鍵詞找片段，仍然能回答', async () => {
  const { getDb } = require('../src/db');
  const g = await newGuest();
  // 片段維持原本的向量，只有「產生問題向量」這一步失敗
  const settings = { useGeminiAnswer: true, useGeminiEmbedding: true, geminiApiKey: 'test', geminiEmbeddingModel: 'focusflow-local-hash-v1', geminiEmbeddingDims: config.ai.localEmbeddingDims };
  await withGemini(429, QUOTA, settings, async () => {
    const r = await ask(g, '梯度下降法如何找到最小值？');
    assert.equal(r.assistantMessage?.questionStatus, 'answered');
    assert.ok(r.assistantMessage.sources.some((x) => /梯度/.test(x.text)));
    assert.equal(getDb().questions.findById(r.assistantMessage.questionId).embedding, null);
  });
});

test('備援也找不到相關片段時，照樣回答資料不足，不硬湊', async () => {
  const g = await newGuest();
  await withGemini(429, QUOTA, { useGeminiAnswer: true, geminiApiKey: 'test' }, async () => {
    const r = await ask(g, '學校餐廳幾點關門？');
    assert.equal(r.assistantMessage.questionStatus, 'no_match');
  });
});

test('評測不使用備援：Gemini 失敗就要回報失敗，分數才可信', async () => {
  const { getDb } = require('../src/db');
  const qa = require('../src/services/qa.service');
  const course = getDb().courses.findOne((c) => c.title.includes('AI'));
  await withGemini(429, QUOTA, { useGeminiAnswer: true, geminiApiKey: 'test' }, async () => {
    await assert.rejects(qa.answerOnce(course, '什麼是過度擬合？'), (e) => e.code === 'AI_QUOTA_EXCEEDED');
  });
});

test('課程頁的建議問題：至少兩位同學問過、而且已有快取的題目，點了馬上有答案', async () => {
  const { getDb } = require('../src/db');
  const g = await newGuest();
  await ask(g, '臺灣人工智慧學校在哪裡上課？'); // 只有一個人問過的題目不能顯示給別人看
  await ask(g, '什麼是決策樹的剪枝？');
  const { suggestions } = (await api(`/courses/${g.courseId}`, { token: g.token })).json.data;
  assert.equal(suggestions.length, 3);
  const faqs = getDb().faqs.find({ courseId: g.courseId }).map((f) => f.question);
  for (const q of suggestions) {
    assert.ok(faqs.includes(q), q);
    const askers = new Set(getDb().questions.find({ courseId: g.courseId, question: q }).map((x) => x.userId));
    assert.ok(askers.size >= 2, `${q} 只有 ${askers.size} 人問過`);
  }
  const r = await ask(await newGuest(), suggestions[0]);
  assert.equal(r.assistantMessage.faqHit, true);
});
