'use strict';
/** 一鍵評測：固定 50 題題庫、可重現的計分、評測不得寫入任何學生資料 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, sleep, DEMO } = require('./helpers');

let s;
test.before(async () => { s = await startServer(); });
test.after(async () => { await s?.close(); });

test('題庫：50 題、三種題型都有，且每個預期答案位置真的出現在該支影片的旁白裡', () => {
  const bank = require('../src/eval/bank');
  const content = require('../src/scripts/demoContent');
  assert.equal(bank.length, 50);
  const count = (t) => bank.filter((b) => b.type === t).length;
  assert.ok(count('fact') >= 30, `事實題 ${count('fact')}`);
  assert.ok(count('cross') >= 8, `跨片段歸納題 ${count('cross')}`);
  assert.ok(count('negative') >= 8, `負向題 ${count('negative')}`);
  assert.equal(new Set(bank.map((b) => b.id)).size, 50, '題號不可重複');
  for (const b of bank) {
    if (b.type === 'negative') { assert.equal(b.expect.length, 0, `${b.id} 負向題不應有預期位置`); continue; }
    assert.ok(b.expect.length >= (b.type === 'cross' ? 2 : 1), `${b.id} 預期位置不足`);
    for (const e of b.expect) {
      const [ck, n] = e.video.split('-');
      const v = content.find((c) => c.key === ck).videos[Number(n) - 1];
      const text = v.sentences.join('').toLowerCase();
      assert.ok(e.any.some((w) => text.includes(w.toLowerCase())), `${b.id}：${e.video} 的旁白找不到 ${e.any.join('／')}`);
    }
  }
});

test('計分：事實題、跨片段題、負向題的判定', () => {
  const { scoreItem } = require('../src/eval/score');
  const seg = (video, text) => ({ videoKey: video, text });
  const fact = { id: 'f', type: 'fact', expect: [{ video: 'ai-2', any: ['過度擬合'] }] };
  const good = scoreItem(fact, { status: 'answered', ranked: [seg('ai-1', 'x'), seg('ai-2', '最怕過度擬合')], cited: [seg('ai-2', '最怕過度擬合')] });
  assert.equal(good.hit3, true);
  assert.equal(good.hit1, false, '預期片段排第 2 名：算 Top-3、不算 Top-1');
  assert.equal(scoreItem(fact, { status: 'answered', ranked: [seg('ai-2', '最怕過度擬合'), seg('ai-1', 'x')], cited: [] }).hit1, true);
  assert.equal(good.citeScore, 5);
  assert.equal(good.refusalScore, 5);
  assert.equal(good.falseRefusal, false);

  const wrongCite = scoreItem(fact, { status: 'answered', ranked: [seg('ai-1', 'x'), seg('ai-1', 'y'), seg('ai-1', 'z'), seg('ai-2', '過度擬合')], cited: [seg('ai-1', 'x')] });
  assert.equal(wrongCite.hit3, false, '預期片段排在第 4 名不算 Top-3 命中');
  assert.equal(wrongCite.citeScore, 3, '有引用但不是預期片段');

  const refused = scoreItem(fact, { status: 'no_match', ranked: [seg('ai-2', '過度擬合')], cited: [] });
  assert.equal(refused.falseRefusal, true);
  assert.equal(refused.refusalScore, 1);
  assert.equal(refused.citeScore, 1);

  const cross = { id: 'c', type: 'cross', expect: [{ video: 'ai-1', any: ['規則'] }, { video: 'ai-3', any: ['深度學習'] }] };
  const half = scoreItem(cross, { status: 'answered', ranked: [seg('ai-1', '規則式系統')], cited: [seg('ai-1', '規則式系統')] });
  assert.equal(half.coverage, 0.5);
  assert.equal(half.citeScore, 3, '跨片段題只引用到一部分');

  const neg = { id: 'n', type: 'negative', expect: [] };
  assert.equal(scoreItem(neg, { status: 'no_match', ranked: [], cited: [] }).correctRefusal, true);
  const answeredNeg = scoreItem(neg, { status: 'answered', ranked: [], cited: [seg('ai-1', 'x')] });
  assert.equal(answeredNeg.correctRefusal, false);
  assert.equal(answeredNeg.refusalScore, 1);
});

test('一鍵評測：管理員執行 50 題，產生摘要與逐題結果，且不寫入任何提問、用量或 FAQ', async () => {
  const db = s.getDb();
  const studentToken = await s.login(...DEMO.student);
  const denied = await s.req('POST', '/admin/eval/runs', { token: studentToken, body: {} });
  assert.equal(denied.status, 403);

  const adminToken = await s.login(...DEMO.admin);
  // 登入本身會記錄使用紀錄，所以在登入之後才開始比對
  const before = { q: db.questions.count(), u: db.usageLogs.count(), f: db.faqs.count() };
  const started = await s.req('POST', '/admin/eval/runs', { token: adminToken, body: { judge: true } });
  assert.equal(started.status, 201);
  const id = started.data.run._id;

  let run;
  for (let i = 0; i < 300; i += 1) {
    run = (await s.req('GET', `/admin/eval/runs/${id}`, { token: adminToken })).data.run;
    if (run.status !== 'running') break;
    await sleep(100);
  }
  assert.equal(run.status, 'completed', run.error);
  assert.equal(run.items.length, 50);
  assert.equal(run.summary.total, 50);
  assert.equal(run.settings.faq, false, '評測一律不走 FAQ 快取');
  assert.match(run.settings.answerProvider, /^template/);
  assert.equal(run.settings.judge, false, '沒有 Gemini 時不做 AI 評分');
  assert.ok(run.summary.hit1Rate > 0 && run.summary.hit1Rate <= run.summary.hit3Rate, 'Top-1 命中率不會高於 Top-3');
  assert.ok(run.summary.byType.fact.hit1Rate > 0);
  assert.ok(run.summary.hit3Rate >= 0.8, `Top-3 檢索命中率只有 ${run.summary.hit3Rate}`);
  assert.ok(run.summary.citeAccuracy >= 0.7, `引用正確率只有 ${run.summary.citeAccuracy}`);
  for (const k of ['correctRefusalRate', 'falseRefusalRate', 'crossCoverage', 'avgLatencyMs', 'p95LatencyMs']) {
    assert.equal(typeof run.summary[k], 'number', `摘要缺少 ${k}`);
  }
  assert.deepEqual(Object.keys(run.summary.byType).sort(), ['cross', 'fact', 'negative']);
  const one = run.items.find((it) => it.type === 'fact');
  assert.ok(one.answer && Array.isArray(one.cited) && Array.isArray(one.top3), '逐題結果要保留原始輸出');

  const list = await s.req('GET', '/admin/eval/runs', { token: adminToken });
  assert.ok(list.data.runs.some((r) => r._id === id && !r.items), '清單只回傳摘要');

  assert.deepEqual({ q: db.questions.count(), u: db.usageLogs.count(), f: db.faqs.count() }, before);
});

test('AI 評審：模型在 JSON 後面多輸出內容時取第一個物件；格式壞掉時重試一次', async () => {
  const { parse, judgeAnswer } = require('../src/eval/judge');
  const gemini = require('../src/services/gemini.client');
  const good = '{"correctness":5,"faithfulness":4,"completeness":3,"clarity":5,"fatal":false,"reason":"說明含 } 符號與 \\"引號\\""}';
  assert.equal(parse(`${good}\n{"correctness":1}`).faithfulness, 4);
  assert.equal(parse(`\`\`\`json\n${good}\n\`\`\`\n以上是評分。}`).completeness, 3);
  assert.throws(() => parse('無法評分'));
  assert.throws(() => parse('{"correctness":9,"faithfulness":4,"completeness":3,"clarity":5}'), /correctness/);

  const original = gemini.generate;
  const replies = ['{"correctness":5,', good];
  let n = 0;
  gemini.generate = async () => ({ text: replies[n++] });
  try {
    const r = await judgeAnswer({ question: 'q', answer: 'a', type: 'fact', reference: 'r' });
    assert.equal(r.correctness, 5);
    assert.equal(n, 2);
    n = 0; replies[1] = '還是壞的';
    await assert.rejects(judgeAnswer({ question: 'q', answer: 'a', type: 'fact', reference: 'r' }));
    assert.equal(n, 2, '最多重試一次');
  } finally { gemini.generate = original; }
});
