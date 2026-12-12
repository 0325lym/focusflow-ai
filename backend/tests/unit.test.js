'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { setupEnv } = require('./helpers');

setupEnv();
const { Store } = require('../src/db/store');
const { parseTranscript, segmentTranscript, parseTimestamp } = require('../src/utils/transcript');
const text = require('../src/utils/text');
const { cosineSimilarity, normalize } = require('../src/utils/vectorSimilarity');
const { formatSec } = require('../src/utils/time');

describe('文件儲存（node:sqlite）', () => {
  test('新增、查詢、更新、刪除與條件查詢', () => {
    const store = new Store(':memory:');
    const c = store.collection('things');
    const a = c.insert({ name: 'A', n: 1 });
    c.insert({ name: 'B', n: 2 });
    assert.ok(a._id && a.createdAt && a.updatedAt);
    assert.equal(c.findById(a._id).name, 'A');
    assert.equal(c.count(), 2);
    assert.equal(c.find({ n: 2 })[0].name, 'B');
    assert.equal(c.find((d) => d.n > 0, { sort: { n: -1 } })[0].name, 'B');
    const u = c.update(a._id, { n: 10 });
    assert.equal(u.n, 10);
    c.update(a._id, (d) => { d.n += 1; });
    assert.equal(c.findById(a._id).n, 11);
    c.delete(a._id);
    assert.equal(c.findById(a._id), null);
    assert.equal(c.count(), 1);
    store.close();
  });

  test('transaction 失敗時回滾', () => {
    const store = new Store(':memory:');
    const c = store.collection('things');
    c.insert({ name: 'keep' });
    assert.throws(() => store.transaction(() => { c.insert({ name: 'temp' }); throw new Error('boom'); }));
    assert.equal(c.count(), 1);
    assert.equal(c.find({ name: 'temp' }).length, 0);
    store.close();
  });
});

describe('逐字稿解析與切段', () => {
  test('SRT 解析時間與文字', () => {
    const cues = parseTranscript('1\n00:00:01,000 --> 00:00:04,500\n第一句。\n\n2\n00:00:05,000 --> 00:00:09,000\n第二句。\n', 'a.srt');
    assert.equal(cues.length, 2);
    assert.equal(cues[0].start, 1);
    assert.equal(cues[0].end, 4.5);
    assert.equal(cues[1].text, '第二句。');
  });

  test('WebVTT 與含時間標記的純文字', () => {
    const vtt = parseTranscript('WEBVTT\n\n00:01.000 --> 00:03.000\n哈囉\n', 'a.vtt');
    assert.equal(vtt.length, 1);
    assert.equal(vtt[0].text, '哈囉');
    const txt = parseTranscript('[00:05] 開場介紹。\n[01:10] 第二段內容。', 'a.txt');
    assert.equal(txt.length, 2);
    assert.equal(txt[1].start, 70);
  });

  test('parseTimestamp / formatSec', () => {
    assert.equal(parseTimestamp('01:02:03,500'), 3723.5);
    assert.equal(parseTimestamp('nope'), null);
    assert.equal(formatSec(83), '01:23');
  });

  test('切段遵守字數、句數與秒數上限', () => {
    const cues = [];
    for (let i = 0; i < 40; i += 1) cues.push({ start: i * 4, end: i * 4 + 4, text: `這是第${i}句測試內容，用來驗證切段規則。` });
    const segs = segmentTranscript(cues, { maxChars: 220, maxSentences: 6, maxSeconds: 45 });
    assert.ok(segs.length > 1);
    for (const s of segs) {
      assert.ok(s.sentenceCount <= 6, 'sentences');
      assert.ok(s.endSec - s.startSec <= 45 + 1e-6, 'seconds');
      assert.ok([...s.text].length <= 220, 'chars');
    }
    assert.deepEqual(segs.map((s) => s.order), segs.map((_, i) => i));
  });
});

describe('文字與向量工具', () => {
  test('keyTerms / termOverlap 抓出中文關鍵詞', () => {
    const terms = text.keyTerms('什麼是過度擬合？');
    assert.ok(terms.length > 0);
    assert.ok(text.termOverlap(terms, '訓練模型時最怕的是過度擬合') > 0);
    assert.equal(text.termOverlap(terms, '完全無關的句子'), 0);
  });

  test('keyTerms 去除提問用語，不產生跨詞雜訊', () => {
    assert.deepEqual(text.keyTerms('幻覺是什麼'), ['幻覺']);
    assert.deepEqual(text.keyTerms('RAG 是什麼'), ['rag']);
    assert.deepEqual(text.keyTerms('人臉偵測用什麼方法'), ['人臉', '臉偵', '偵測', '方法']);
    assert.deepEqual(text.keyTerms('高斯模糊有什麼用'), ['高斯', '斯模', '模糊']);
    assert.deepEqual(text.keyTerms('Canny 的門檻值怎麼設'), ['門檻', '檻值', 'canny'], '落單單字不當關鍵詞');
    assert.deepEqual(text.keyTerms('什麼是熵'), ['熵'], '沒有其他關鍵詞時保留單字');
  });

  test('normalizeQuestion 去除標點與空白差異', () => {
    assert.equal(text.normalizeQuestion('什麼是 RAG？'), text.normalizeQuestion('什麼是RAG?'));
  });

  test('Email 驗證與字數計算', () => {
    assert.ok(text.isValidEmail('a@b.edu.tw'));
    assert.ok(!text.isValidEmail('not-an-email'));
    assert.equal(text.charLength('過度擬合'), 4);
  });

  test('cosineSimilarity', () => {
    assert.ok(Math.abs(cosineSimilarity([1, 0], [1, 0]) - 1) < 1e-9);
    assert.ok(Math.abs(cosineSimilarity([1, 0], [0, 1])) < 1e-9);
    const n = normalize([3, 4]);
    assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-9);
  });
});

describe('AI 回答後處理', () => {
  test('stripMarkdown 移除粗體、標題、行內程式碼，條列改為「・」', () => {
    const { stripMarkdown } = require('../src/services/answerGeneration.service');
    const out = stripMarkdown('根據課程：\n\n\n1. **增加資料量** [1]。\n* 很難解釋 [2]\n- 第三點\n## 標題\n用 `cv2.imread` 讀取');
    assert.equal(out, '根據課程：\n\n1. 增加資料量 [1]。\n・很難解釋 [2]\n・第三點\n標題\n用 cv2.imread 讀取');
  });
});

describe('提問熱區', () => {
  test('buildHeatmap：重疊時段計數、同題同段只算一次、超出長度夾到最後一格', () => {
    const { buildHeatmap } = require('../src/services/heatmap.service');
    const qs = [
      { _id: 'a', question: 'A', createdAt: '2026-12-01T00:00:00Z', sources: [{ videoId: 'v', startSec: 0, endSec: 10 }, { videoId: 'v', startSec: 5, endSec: 16 }] },
      { _id: 'b', question: 'B', createdAt: '2026-12-02T00:00:00Z', sources: [{ videoId: 'v', startSec: 95, endSec: 130 }] },
      { _id: 'c', question: 'C', createdAt: '2026-12-03T00:00:00Z', sources: [{ videoId: 'other', startSec: 0, endSec: 10 }] },
    ];
    const h = buildHeatmap({ questions: qs, videoId: 'v', durationSec: 100, binCount: 10, includeQuestions: true });
    assert.equal(h.bins.length, 10);
    assert.equal(h.binSec, 10);
    assert.equal(h.bins[0].count, 1);
    assert.equal(h.bins[1].count, 1);
    assert.equal(h.bins[9].count, 1);
    assert.equal(h.total, 2);
    assert.equal(h.max, 1);
    assert.deepEqual(h.bins[0].questions.map((q) => q.question), ['A']);
    assert.deepEqual(Object.keys(h.bins[0].questions[0]).sort(), ['askedAt', 'question']);
    assert.equal(buildHeatmap({ questions: qs, videoId: 'v', durationSec: 100, binCount: 10 }).bins[0].questions, undefined);
  });

  test('buildHeatmap：兩個片段交界的格子只算進其中一段，不會因為重疊而變成假的熱點', () => {
    const { buildHeatmap } = require('../src/services/heatmap.service');
    const q = (question, startSec, endSec) => ({ question, createdAt: '2026-12-01T00:00:00Z', sources: [{ videoId: 'v', startSec, endSec }] });
    const h = buildHeatmap({ questions: [q('前段', 0, 43), q('後段', 43, 100)], videoId: 'v', durationSec: 100, binCount: 10, includeQuestions: true });
    assert.equal(h.max, 1);
    assert.deepEqual(h.bins[3].questions.map((x) => x.question), ['前段']);
    assert.deepEqual(h.bins[4].questions.map((x) => x.question), ['後段']);
    const short = buildHeatmap({ questions: [q('很短', 41, 42)], videoId: 'v', durationSec: 100, binCount: 10 });
    assert.deepEqual(short.bins.map((b) => b.count), [0, 0, 0, 0, 1, 0, 0, 0, 0, 0], '比一格還短的片段仍要看得到');
  });

  test('buildHeatmap：片段之間的短暫停頓不會變成中間的破洞', () => {
    const { buildHeatmap } = require('../src/services/heatmap.service');
    const q = (startSec, endSec) => ({ question: 'x', createdAt: '2026-12-01T00:00:00Z', sources: [{ videoId: 'v', startSec, endSec }] });
    const p = { questions: [q(0, 44.8), q(45.3, 80)], videoId: 'v', durationSec: 100, binCount: 10, segmentStarts: [0, 45.3, 90] };
    assert.deepEqual(buildHeatmap(p).bins.map((b) => b.count), [1, 1, 1, 1, 1, 1, 1, 1, 0, 0], '只補短暫停頓，較長的空白照實顯示');
  });

  test('buildHeatmap：長度為 0、來源時間是負數或 NaN 都不產生錯誤的格', () => {
    const { buildHeatmap } = require('../src/services/heatmap.service');
    const h = buildHeatmap({ questions: [{ _id: 'x', question: 'X', createdAt: '2026-12-01T00:00:00Z', sources: [{ videoId: 'v', startSec: -5, endSec: NaN }] }], videoId: 'v', durationSec: 0, binCount: 4 });
    assert.equal(h.bins.length, 4);
    assert.ok(h.bins.every((b) => Number.isFinite(b.startSec) && Number.isFinite(b.endSec) && Number.isFinite(b.count)));
    assert.equal(h.bins[0].count, 1);
    assert.equal(h.total, 1);
  });

  test('buildHeatmap：每格提問新到舊，最多 20 筆', () => {
    const { buildHeatmap } = require('../src/services/heatmap.service');
    const qs = Array.from({ length: 25 }, (_, i) => ({ _id: `q${i}`, question: `Q${i}`, createdAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), sources: [{ videoId: 'v', startSec: 0, endSec: 1 }] }));
    const h = buildHeatmap({ questions: qs, videoId: 'v', durationSec: 40, binCount: 4, includeQuestions: true });
    assert.equal(h.bins[0].count, 25);
    assert.equal(h.bins[0].questions.length, 20);
    assert.equal(h.bins[0].questions[0].question, 'Q24');
  });
});

describe('影片重點摘要', () => {
  const demo = require('../src/scripts/demoContent');
  const toSegments = (sentences, per) => {
    const segs = [];
    for (let i = 0; i + per <= sentences.length; i += per) segs.push({ startSec: i * 10, endSec: i * 10 + per * 10, text: sentences.slice(i, i + per).join('') });
    return segs;
  };

  test('extractiveSummary：點數、時間對齊片段、略過開場白、字數上限', () => {
    const { extractiveSummary } = require('../src/services/summary.service');
    const segs = toSegments(demo[0].videos[1].sentences.slice(0, 12), 2);
    assert.equal(segs.length, 6);
    const points = extractiveSummary(segs);
    assert.equal(points.length, 3);
    const starts = new Set(segs.map((x) => x.startSec));
    assert.ok(points.every((p) => starts.has(p.startSec)));
    assert.deepEqual(points.map((p) => p.startSec), [...points.map((p) => p.startSec)].sort((a, b) => a - b));
    assert.ok(points.every((p) => !/^(上一講|今天|這一講)/.test(p.text)), JSON.stringify(points));
    assert.ok(points.every((p) => p.text && [...p.text].length <= 60));
    assert.ok(points.every((p) => p.title === ''));
  });

  test('extractiveSummary：片段少於 3 個時每段一點，沒有片段回傳空陣列，片段多時最多 5 點', () => {
    const { extractiveSummary } = require('../src/services/summary.service');
    const all = toSegments(demo[0].videos[2].sentences, 1);
    assert.equal(extractiveSummary(all.slice(0, 2)).length, 2);
    assert.deepEqual(extractiveSummary([]), []);
    assert.equal(extractiveSummary(all.slice(0, 7)).length, 4);
    assert.ok(all.length >= 12);
    assert.equal(extractiveSummary(all).length, 5);
  });
});
