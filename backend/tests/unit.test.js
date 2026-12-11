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
