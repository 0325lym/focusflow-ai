'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, DEMO, sleep } = require('./helpers');

let s; let tt; let st; let at; let ai; let cv; let draft;
before(async () => {
  s = await startServer();
  tt = await s.login(...DEMO.teacher);
  st = await s.login(...DEMO.student);
  at = await s.login(...DEMO.admin);
  const all = (await s.req('GET', '/courses', { token: at })).data;
  ai = all.find((c) => c.title.startsWith('AI'));
  cv = all.find((c) => c.title.includes('OpenCV'));
  draft = all.find((c) => c.status === 'draft');
});
after(async () => { await s.close(); });

test('學生只看得到有效修課且已發布的課程', async () => {
  const mine = (await s.req('GET', '/courses', { token: st })).data.map((c) => c._id).sort();
  assert.deepEqual(mine, [ai._id, cv._id].sort());
  const st3 = await s.login(...DEMO.student3);
  assert.equal((await s.req('GET', `/courses/${ai._id}`, { token: st3 })).status, 403);
  assert.equal((await s.req('GET', `/courses/${draft._id}`, { token: st })).status, 403);
});

test('教師不能管理其他教師的課程', async () => {
  const r = await s.req('PATCH', `/courses/${draft._id}`, { token: tt, body: { title: '偷改' } });
  assert.equal(r.status, 403);
});

test('提問：回答附上可點擊的影片片段，並扣除每日額度', async () => {
  const q0 = (await s.req('GET', '/qa/quota', { token: st })).data;
  const r = await s.req('POST', '/qa/ask', { token: st, body: { courseId: ai._id, question: '神經網路的反向傳播是什麼？' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'answered');
  assert.ok(r.data.sources.length > 0);
  assert.ok(r.data.sources.every((x) => x.videoId && typeof x.startSec === 'number'));
  assert.equal(r.data.quota.used, q0.used + 1);
});

test('提問：超過 50 字或空白被拒，非修課課程被拒', async () => {
  const long = await s.req('POST', '/qa/ask', { token: st, body: { courseId: ai._id, question: '問'.repeat(51) } });
  assert.equal(long.status, 400);
  const empty = await s.req('POST', '/qa/ask', { token: st, body: { courseId: ai._id, question: '   ' } });
  assert.equal(empty.status, 400);
  const st3 = await s.login(...DEMO.student3);
  const notEnrolled = await s.req('POST', '/qa/ask', { token: st3, body: { courseId: ai._id, question: '什麼是過度擬合？' } });
  assert.equal(notEnrolled.status, 403);
});

test('相同問題第二次命中 FAQ 快取', async () => {
  const q = '強化學習是什麼？';
  const first = await s.req('POST', '/qa/ask', { token: st, body: { courseId: ai._id, question: q } });
  assert.equal(first.status, 200);
  const st2 = await s.login(...DEMO.student2);
  const second = await s.req('POST', '/qa/ask', { token: st2, body: { courseId: ai._id, question: q } });
  assert.equal(second.status, 200);
  if (first.data.status === 'answered') assert.equal(second.data.faqHit, true);
});

test('每日提問上限：用完後回 429，管理員設為不限次數後可再提問', async () => {
  const reg = await s.req('POST', '/auth/register', { body: { name: '額度測試', email: 'quota@test.tw', password: 'Quota12345' } });
  const sid = reg.data.user._id;
  await s.req('POST', `/courses/${ai._id}/enrollments`, { token: tt, body: { email: 'quota@test.tw' } });
  const qt = reg.data.token;
  await s.req('PATCH', `/admin/users/${sid}`, { token: at, body: { dailyAskLimit: 1 } });
  assert.equal((await s.req('POST', '/qa/ask', { token: qt, body: { courseId: ai._id, question: '什麼是監督式學習？' } })).status, 200);
  const blocked = await s.req('POST', '/qa/ask', { token: qt, body: { courseId: ai._id, question: '什麼是非監督式學習？' } });
  assert.equal(blocked.status, 429);
  await s.req('PATCH', `/admin/users/${sid}`, { token: at, body: { dailyAskLimit: -1 } });
  assert.equal((await s.req('POST', '/qa/ask', { token: qt, body: { courseId: ai._id, question: '什麼是非監督式學習？' } })).status, 200);
});

test('對話：追問會帶入前文脈絡', async () => {
  const conv = await s.req('POST', '/conversations', { token: st, body: { courseId: ai._id } });
  assert.equal(conv.status, 201);
  const m1 = await s.req('POST', `/conversations/${conv.data._id}/messages`, { token: st, body: { content: '什麼是過度擬合？' } });
  assert.ok([200, 201].includes(m1.status));
  const m2 = await s.req('POST', `/conversations/${conv.data._id}/messages`, { token: st, body: { content: '那要怎麼避免？' } });
  assert.ok([200, 201].includes(m2.status));
  const { messages } = (await s.req('GET', `/conversations/${conv.data._id}/messages`, { token: st })).data;
  assert.equal(messages.length, 4);
  const follow = s.getDb().questions.find((x) => x.question === '那要怎麼避免？')[0];
  assert.match(follow.retrievalQuery, /過度擬合/, '追問的檢索查詢應帶入前一題主題');
});

test('CSV 匯入：新建帳號、加入既有學生、略過錯誤列', async () => {
  const csv = 'studentId,name,email\nS11300001,匯入甲,s11300001@test.edu.tw\nS11300002,陳大文,student3@focusflow.local\nX,壞資料,not-email\n';
  const r = await s.req('POST', `/courses/${cv._id}/enrollments/import`, { token: tt, body: { csvText: csv } });
  assert.equal(r.status, 200);
  assert.equal(r.data.created, 1);
  assert.equal(r.data.skipped.length, 1);
  const roster = (await s.req('GET', `/courses/${cv._id}/enrollments`, { token: tt })).data.items;
  assert.ok(roster.some((e) => (e.student?.email || e.email) === 's11300001@test.edu.tw'));
  const login = await s.req('POST', '/auth/login', { body: { email: 's11300001@test.edu.tw', password: 'S11300001', role: 'student' } });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.mustChangePassword, true);
});

test('觀看進度：達 80% 才記為完成', async () => {
  const v = (await s.req('GET', `/courses/${cv._id}`, { token: st })).data.videos.find((x) => !x.watched) || (await s.req('GET', `/courses/${cv._id}`, { token: st })).data.videos[0];
  assert.ok(v, '課程要有影片');
  assert.equal((await s.req('GET', `/courses/${cv._id}/videos`, { token: st })).status, 403, '學生不能使用管理用影片列表');
  const low = await s.req('POST', `/courses/${cv._id}/videos/${v._id}/complete`, { token: st, body: { watchedSec: 5, durationSec: 100 } });
  assert.notEqual(low.status, 200);
  const okR = await s.req('POST', `/courses/${cv._id}/videos/${v._id}/complete`, { token: st, body: { watchedSec: 85, durationSec: 100 } });
  assert.equal(okR.status, 200);
  const course = (await s.req('GET', `/courses/${cv._id}`, { token: st })).data;
  assert.ok(course.progress > 0);
});

test('LINE：簽章錯誤回 401；綁定碼 → 綁定 → 切換課程 → 提問', async () => {
  const bad = await s.req('POST', '/line/webhook', { rawBody: '{"events":[]}', headers: { 'X-Line-Signature': 'bad' } });
  assert.equal(bad.status, 401);
  const body = JSON.stringify({ events: [] });
  const sig = crypto.createHmac('sha256', 'focusflow-dev-line-secret').update(body).digest('base64');
  const good = await s.req('POST', '/line/webhook', { rawBody: body, headers: { 'X-Line-Signature': sig } });
  assert.equal(good.status, 200);

  const U = `Utest${Date.now()}`;
  const say = async (payload) => {
    const r = await s.req('POST', '/dev/line/send', { body: { lineUserId: U, ...payload } });
    assert.equal(r.status, 200);
    const out = await s.waitFor(async () => {
      const o = (await s.req('GET', `/dev/line/outbox?lineUserId=${U}&replyToken=${r.data.replyToken}`)).data;
      return o.length ? o : null;
    });
    return out.flatMap((m) => m.messages);
  };
  const unbound = await say({ text: '什麼是過度擬合' });
  assert.match(unbound[0].text, /綁定/);

  const bt = await s.req('POST', '/line/bind-token', { token: st, body: { courseId: ai._id } });
  assert.equal(bt.status, 200);
  const bound = await say({ text: `綁定 ${bt.data.token}` });
  assert.match(bound.map((m) => m.text).join(''), /綁定成功/);
  assert.equal((await s.req('GET', '/line/status', { token: st })).data.bound, true);
  const reuse = await say({ text: `綁定 ${bt.data.token}` });
  assert.doesNotMatch(reuse.map((m) => m.text || '').join(''), /綁定成功/, '綁定碼只能用一次');

  const menu = await say({ text: '切換課程' });
  assert.equal(menu[0].type, 'template');
  const switched = await say({ postbackData: `action=select_course&courseId=${cv._id}` });
  assert.match(switched[0].text, /OpenCV/);
  const answer = await say({ text: 'Canny 邊緣偵測的門檻值是什麼？' });
  assert.match(answer.map((m) => m.text).join(''), /參考片段|課程|不足/);

  const un = await s.req('DELETE', '/line/bind', { token: st });
  assert.equal(un.status, 200);
  assert.equal((await s.req('GET', '/line/status', { token: st })).data.bound, false);
  await sleep(10);
});

// ---------------- 檢索過程 trace ----------------
function unlimited(email) {
  const u = s.getDb().users.findOne({ email });
  return s.req('PATCH', `/admin/users/${u._id}`, { token: at, body: { dailyAskLimit: -1 } });
}

test('提問回傳檢索過程 trace：分數、關鍵詞與採用標記', async () => {
  await unlimited(DEMO.student[0]);
  const r = await s.req('POST', '/qa/ask', { token: st, body: { courseId: ai._id, question: '訓練集、驗證集和測試集怎麼分？' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'answered');
  const t = r.data.trace;
  assert.equal(t.mode, 'retrieval');
  assert.ok(t.terms.length > 0);
  assert.equal(t.lexicalWeight, 0.3);
  assert.equal(t.faq, null);
  assert.ok(t.embedding.model && t.embedding.dims > 0);
  assert.ok(t.candidates.length > 0 && t.candidates.length <= t.topK);
  for (const c of t.candidates) {
    assert.ok(Math.abs(c.rank - (c.cos + 0.3 * c.lexical)) < 0.001);
    assert.ok([...c.preview].length <= 40);
    assert.ok(c.matchedTerms.every((w) => t.terms.includes(w)));
  }
  assert.deepEqual(t.candidates.filter((c) => c.used).map((c) => c.segmentId).sort(), r.data.sources.map((x) => x.segmentId).sort());
  const ranks = t.candidates.map((c) => c.rank);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => b - a));
  const rec = s.getDb().questions.findById(r.data.questionId);
  assert.equal(rec.trace.mode, 'retrieval');
});

test('FAQ 命中時 trace 顯示相似度與門檻', async () => {
  await unlimited(DEMO.student[0]);
  await unlimited(DEMO.student2[0]);
  const q = '測試集什麼時候才使用？';
  const first = await s.req('POST', '/qa/ask', { token: st, body: { courseId: ai._id, question: q } });
  assert.equal(first.data.status, 'answered');
  const st2 = await s.login(...DEMO.student2);
  const second = await s.req('POST', '/qa/ask', { token: st2, body: { courseId: ai._id, question: q } });
  assert.equal(second.data.faqHit, true);
  const t = second.data.trace;
  assert.equal(t.mode, 'faq');
  assert.equal(t.faq.threshold, 0.95);
  assert.ok(t.faq.similarity >= t.faq.threshold);
  assert.equal(t.faq.matchedQuestion, q);
  assert.deepEqual(t.candidates, []);
});

test('對話訊息帶 trace，重新載入仍在', async () => {
  await unlimited(DEMO.student[0]);
  const conv = await s.req('POST', '/conversations', { token: st, body: { courseId: ai._id } });
  const m = await s.req('POST', `/conversations/${conv.data._id}/messages`, { token: st, body: { content: '強化學習靠什麼來學習？' } });
  assert.equal(m.data.assistantMessage.trace.mode, 'retrieval');
  const { messages } = (await s.req('GET', `/conversations/${conv.data._id}/messages`, { token: st })).data;
  const reply = messages.find((x) => x.role === 'assistant');
  assert.equal(reply.trace.mode, 'retrieval');
  assert.ok(reply.trace.candidates.length > 0);
});

test('追問判斷：完整的新問題不黏上前一題，代名詞或太短的問題才補主題', async () => {
  await unlimited(DEMO.student[0]);
  const conv = await s.req('POST', '/conversations', { token: st, body: { courseId: ai._id } });
  const say = async (content) => (await s.req('POST', `/conversations/${conv.data._id}/messages`, { token: st, body: { content } })).data.assistantMessage.trace;
  await say('反向傳播是怎麼調整權重的？');
  assert.equal((await say('為什麼深度學習像黑盒子？')).contextualized, false);
  assert.equal((await say('過度擬合要怎麼避免？')).contextualized, false);
  const t = await say('那要怎麼解決？');
  assert.equal(t.contextualized, true);
  assert.match(t.retrievalQuery, /過度擬合/);
  assert.equal((await say('為什麼？')).contextualized, true);
});

test('熱區：學生只拿到次數，老師看得到提問，無權限者 403，老師提問不計入', async () => {
  const detail = (await s.req('GET', `/courses/${ai._id}`, { token: st })).data;
  const vid = detail.videos[1]._id; // 第二講：機器學習的三種類型（示範提問最多）
  const path = `/courses/${ai._id}/videos/${vid}/heatmap`;
  const asStudent = await s.req('GET', path, { token: st });
  assert.equal(asStudent.status, 200);
  assert.equal(asStudent.data.bins.length, 40);
  assert.ok(asStudent.data.total > 0);
  assert.ok(asStudent.data.bins.every((b) => b.questions === undefined));
  const asTeacher = await s.req('GET', path, { token: tt });
  assert.equal(asTeacher.status, 200);
  assert.ok(asTeacher.data.bins.filter((b) => b.count > 0).every((b) => b.questions.length > 0));
  const st3 = await s.login(...DEMO.student3);
  assert.equal((await s.req('GET', path, { token: st3 })).status, 403);
  const t2 = await s.login(...DEMO.teacher2);
  assert.equal((await s.req('GET', path, { token: t2 })).status, 403);
  const before = asTeacher.data.total;
  await s.req('POST', '/qa/ask', { token: tt, body: { courseId: ai._id, question: '監督式學習和非監督式學習差在哪？' } });
  assert.equal((await s.req('GET', path, { token: tt })).data.total, before);
  assert.equal((await s.req('GET', `/courses/${ai._id}/videos/${detail.videos[0]._id}x/heatmap`, { token: tt })).status, 403);
});

test('重點摘要：學生可讀並快取，片段數改變就重算，無權限者 403', async () => {
  const detail = (await s.req('GET', `/courses/${ai._id}`, { token: st })).data;
  const vid = detail.videos[0]._id;
  const path = `/courses/${ai._id}/videos/${vid}/summary`;
  const first = await s.req('GET', path, { token: st });
  assert.equal(first.status, 200);
  const segCount = s.getDb().segments.count({ videoId: vid });
  assert.equal(first.data.points.length, segCount < 3 ? segCount : Math.min(5, Math.max(3, Math.round(segCount / 2))));
  assert.equal(first.data.provider, 'extractive');
  const second = await s.req('GET', path, { token: st });
  assert.equal(second.data.generatedAt, first.data.generatedAt);
  s.getDb().videos.update(vid, (d) => { d.summary = { ...d.summary, segmentCount: 999, points: [{ title: '', text: '舊的', startSec: 0, endSec: 1 }] }; });
  const third = await s.req('GET', path, { token: st });
  assert.notEqual(third.data.points[0].text, '舊的');
  const st3 = await s.login(...DEMO.student3);
  assert.equal((await s.req('GET', path, { token: st3 })).status, 403);
});

test('教師首頁「最常被引用的影片」附上可預覽的課程', async () => {
  const d = (await s.req('GET', '/stats/teacher', { token: tt })).data;
  assert.ok(d.mostCited.length > 0);
  const mine = new Set((await s.req('GET', '/courses', { token: tt })).data.map((c) => c._id));
  for (const m of d.mostCited.filter((x) => x.available)) {
    assert.ok(mine.has(m.courseId), `${m.title} 應附上老師自己的課程`);
    const c = (await s.req('GET', `/courses/${m.courseId}`, { token: tt })).data;
    assert.ok(c.videos.some((v) => v._id === m.videoId));
  }
});

test('重點摘要：Gemini 暫時失敗時先用擷取式，冷卻 10 分鐘後再試 Gemini', async () => {
  const config = require('../src/config');
  const gemini = require('../src/services/gemini.client');
  const { getDb } = require('../src/db');
  const db = getDb();
  const course = (await s.req('GET', '/courses', { token: tt })).data[0];
  const vid = (await s.req('GET', `/courses/${course._id}`, { token: tt })).data.videos[0]._id;
  const url = `/courses/${course._id}/videos/${vid}/summary`;
  const segCount = db.segments.count({ videoId: vid });
  const want = segCount < 3 ? segCount : Math.min(5, Math.max(3, Math.round(segCount / 2)));
  const orig = gemini.generate;
  let calls = 0;
  db.videos.update(vid, { summary: null });
  config.ai.useGeminiAnswer = true;
  try {
    gemini.generate = async () => { calls += 1; throw new Error('503 服務忙碌'); };
    assert.equal((await s.req('GET', url, { token: tt })).data.provider, 'extractive');
    assert.equal(calls, 1);

    gemini.generate = async ({ prompt }) => {
      calls += 1;
      const starts = [...prompt.matchAll(/^\[([\d.]+)\]/gm)].map((m) => Number(m[1])).slice(0, want);
      return { text: JSON.stringify(starts.map((st, i) => ({ title: `重點${i + 1}`, text: `第 ${i + 1} 個重點`, startSec: st }))) };
    };
    assert.equal((await s.req('GET', url, { token: tt })).data.provider, 'extractive', '冷卻期間沿用擷取式');
    assert.equal(calls, 1, '冷卻期間不重打 Gemini');

    db.videos.update(vid, (d) => { d.summary.retryAt = new Date(Date.now() - 1000).toISOString(); });
    const r = (await s.req('GET', url, { token: tt })).data;
    assert.match(r.provider, /^gemini:/);
    assert.equal(r.points.length, want);
    assert.equal(calls, 2);
  } finally {
    gemini.generate = orig;
    config.ai.useGeminiAnswer = false;
  }
});
