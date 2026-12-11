'use strict';
/** 示範資料：demo 時熱區、FAQ、儀表板要有足夠資料，且一律用本機模板產生（不吃 Gemini 額度） */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let s;
test.before(async () => { s = await startServer(); });
test.after(async () => { await s?.close(); });

function taipeiDay(iso) {
  return new Date(new Date(iso).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

test('示範資料：約 50 題提問、各課程熱區有明顯高峰、每人每天不超過上限', async () => {
  const { getDb } = require('../src/db');
  const heatmap = require('../src/services/heatmap.service');
  const db = getDb();

  const total = db.questions.count();
  assert.ok(total >= 45 && total <= 60, `提問數 ${total} 應介於 45～60`);

  const teacher = db.users.findOne({ email: 'teacher@focusflow.local' });
  const courses = db.courses.scan((c) => c.teacherId === teacher._id);
  assert.equal(courses.length, 2);
  for (const c of courses) {
    const maxes = c.videoIds.map((vid) => heatmap.heatmapFor(teacher, c._id, vid).max);
    assert.ok(Math.max(...maxes) >= 3, `${c.title} 熱區最高只有 ${Math.max(...maxes)}`);
  }

  const perDay = new Map();
  for (const q of db.questions.scan(() => true)) {
    const key = `${q.userId}|${taipeiDay(q.createdAt)}`;
    perDay.set(key, (perDay.get(key) || 0) + 1);
    assert.notEqual(taipeiDay(q.createdAt), taipeiDay(new Date().toISOString()), '示範提問不可占用今天的額度');
  }
  for (const [key, n] of perDay) assert.ok(n <= 5, `${key} 一天問了 ${n} 題`);

  const noMatch = db.questions.count({ status: 'no_match' });
  assert.ok(noMatch >= 3 && noMatch <= 4, `課程沒講到的題目有 ${noMatch} 題，應為 3～4`);
  assert.ok(db.questions.count({ faqHit: true }) >= 2, '至少 2 題命中 FAQ 快取');
  assert.ok(db.shortScripts.count() >= 1, '要有一份事先產生好的短影音腳本');
});

test('示範資料：即使設定了 Gemini，也一律用本機模板產生，結束後還原設定', async () => {
  const config = require('../src/config');
  const { getDb } = require('../src/db');
  const { ensureBaseline } = require('../src/scripts/seedDemo');
  config.ai.useGeminiAnswer = true;
  try {
    await ensureBaseline({ log: () => {}, reset: true });
    assert.equal(config.ai.useGeminiAnswer, true, '結束後要還原 Gemini 設定');
    const db = getDb();
    const providers = new Set(db.questions.scan(() => true).map((q) => q.provider));
    assert.deepEqual([...providers], ['template:focusflow-extractive-v1']);
    assert.ok(db.shortScripts.count() >= 1);
  } finally {
    config.ai.useGeminiAnswer = false;
  }
});
