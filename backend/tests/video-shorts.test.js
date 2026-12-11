'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, DEMO, fakeMp4 } = require('./helpers');

let s; let tt; let st; let ai; let cv;
before(async () => {
  s = await startServer();
  tt = await s.login(...DEMO.teacher);
  st = await s.login(...DEMO.student);
  const all = (await s.req('GET', '/courses', { token: tt })).data;
  ai = all.find((c) => c.title.startsWith('AI'));
  cv = all.find((c) => c.title.includes('OpenCV'));
});
after(async () => { await s.close(); });

const SRT = '1\n00:00:00,000 --> 00:00:20,000\n強化學習讓代理人在環境中嘗試動作，依獎勵調整策略。\n\n2\n00:00:20,000 --> 00:00:40,000\n探索與利用要取得平衡，太早只利用已知最好的動作可能錯過更好的選擇。\n';
const videoStatus = async (id) => (await s.req('GET', `/videos/${id}`, { token: tt })).data;

test('批次上傳：影片＋同名字幕 → Pipeline 完成；假影片檔被拒', async () => {
  const fd = new FormData();
  fd.append('courseId', ai._id);
  fd.append('videos', new Blob([fakeMp4(1)], { type: 'video/mp4' }), '第五講 強化學習.mp4');
  fd.append('transcripts', new Blob([SRT], { type: 'text/plain' }), '第五講 強化學習.srt');
  const up = await s.req('POST', '/videos/batches', { token: tt, form: fd });
  assert.equal(up.status, 201);
  const vid = up.data.items[0].videoId;
  const done = await s.waitFor(async () => { const v = await videoStatus(vid); return ['completed', 'failed'].includes(v.processing.status) ? v : null; });
  assert.equal(done.processing.status, 'completed', done.processing.error);
  assert.ok(done.segmentCount >= 1);
  const course = (await s.req('GET', `/courses/${ai._id}`, { token: st })).data;
  assert.ok(course.videos.some((v) => v._id === vid), '學生可看到新影片');

  const bad = new FormData();
  bad.append('courseId', ai._id);
  bad.append('videos', new Blob([Buffer.from('not a video')], { type: 'video/mp4' }), 'fake.mp4');
  const r = await s.req('POST', '/videos/batches', { token: tt, form: bad });
  const item = r.data?.items?.[0];
  assert.ok(r.status >= 400 || item?.error, '容器檢查失敗的檔案不建立影片');
});

test('無字幕且未設定語音轉錄 → 失敗；補上逐字稿後自動重新處理完成', async () => {
  const fd = new FormData();
  fd.append('courseId', cv._id);
  fd.append('videos', new Blob([fakeMp4(2)], { type: 'video/mp4' }), '沒有字幕.mp4');
  const up = await s.req('POST', '/videos/batches', { token: tt, form: fd });
  const vid = up.data.items[0].videoId;
  const failed = await s.waitFor(async () => { const v = await videoStatus(vid); return v.processing.status === 'failed' ? v : null; });
  assert.ok(failed.processing.error);
  const tf = new FormData();
  tf.append('transcript', new Blob(['[00:03] 形態學運算包含侵蝕與膨脹。\n[00:15] 開運算是先侵蝕再膨脹，可以去除小雜點。'], { type: 'text/plain' }), '形態學.txt');
  s.getDb().videos.update(vid, (d) => { d.summary = { points: [{ title: '', text: '舊摘要', startSec: 0, endSec: 1 }], provider: 'extractive', segmentCount: 0, generatedAt: '2026-01-01T00:00:00.000Z' }; });
  const att = await s.req('POST', `/videos/${vid}/transcript`, { token: tt, form: tf });
  assert.equal(att.status, 200);
  const ok = await s.waitFor(async () => { const v = await videoStatus(vid); return v.processing.status === 'completed' ? v : null; });
  assert.ok(ok.segmentCount >= 1);
  assert.equal(s.getDb().videos.findById(vid).summary, null, '重新切段後摘要快取應清除');
  const sum = await s.req('GET', `/courses/${cv._id}/videos/${vid}/summary`, { token: tt });
  assert.equal(sum.status, 200);
  assert.equal(s.getDb().videos.findById(vid).summary.segmentCount, ok.segmentCount);
  const again = await s.req('POST', `/videos/${vid}/retry`, { token: tt });
  assert.equal(again.status, 409, '已完成的影片不可重試');

  const mount = await s.req('POST', `/videos/${vid}/mount`, { token: tt, body: { courseId: ai._id } });
  assert.equal(mount.status, 200);
  const un = await s.req('DELETE', `/courses/${ai._id}/videos/${vid}/mount`, { token: tt });
  assert.equal(un.status, 200);
});

test('YouTube 連結＋貼上逐字稿 → 處理完成', async () => {
  const fd = new FormData();
  fd.append('courseId', ai._id);
  fd.append('url', 'https://youtu.be/dQw4w9WgXcQ');
  fd.append('title', '補充：損失函數');
  fd.append('transcriptText', '[00:00] 損失函數衡量預測和答案的差距。\n[00:25] 分類問題常用交叉熵。');
  const r = await s.req('POST', '/videos/youtube', { token: tt, form: fd });
  assert.equal(r.status, 201);
  const done = await s.waitFor(async () => { const v = await videoStatus(r.data._id); return v.processing.status === 'completed' ? v : null; });
  assert.equal(done.title, '補充：損失函數');
  const bad = new FormData();
  bad.append('courseId', ai._id);
  bad.append('url', 'https://example.com/video');
  assert.equal((await s.req('POST', '/videos/youtube', { token: tt, form: bad })).status, 400);
});

test('短影音：建立 → 生成 → 要求修改 → 重新生成 → 上傳成品 → 審核 → 學生短片牆', async () => {
  const cands = (await s.req('GET', `/short-scripts/candidates?courseId=${ai._id}`, { token: tt })).data;
  assert.ok(cands.length > 0);
  const created = await s.req('POST', '/short-scripts', { token: tt, body: { courseId: ai._id, topicKey: cands[0].topicKey } });
  assert.equal(created.status, 201, JSON.stringify({ topic: cands[0].topic, error: created.error }));
  assert.equal(created.data.status, 'evidence_ready');
  assert.ok(created.data.evidence.length >= 2);
  const id = created.data._id;

  const g = (await s.req('POST', `/short-scripts/${id}/generate`, { token: tt })).data;
  assert.equal(g.status, 'generated');
  const v1 = g.versions.at(-1).payload;
  assert.equal(v1.beats.length, 8);
  const codes = new Set(created.data.evidence.map((e) => e.code));
  assert.ok(v1.beats.every((b) => b.citations.every((c) => codes.has(c))), '引用只能落在凍結證據');
  const narr = v1.beats.slice(1, 6).map((b) => b.narration.replace(/^[^：]+：/, ''));
  assert.equal(new Set(narr).size, narr.length, '各段口白不應重複');

  const rc = await s.req('POST', `/short-scripts/${id}/request-changes`, { token: tt, body: { feedbackType: 'narrative', feedback: '語氣更輕鬆一點' } });
  assert.equal(rc.data.status, 'changes_requested');
  const rg = (await s.req('POST', `/short-scripts/${id}/regenerate`, { token: tt })).data;
  assert.equal(rg.versions.length, 2);

  const f = new FormData();
  f.append('file', new Blob([fakeMp4(3)], { type: 'video/mp4' }), 'short.mp4');
  f.append('title', '一分鐘搞懂 #Shorts');
  f.append('description', '測試');
  f.append('aiDisclosureConfirmed', 'false');
  f.append('consentConfirmed', 'true');
  assert.equal((await s.req('POST', `/short-scripts/${id}/asset`, { token: tt, form: f })).status, 400, '未勾選 AI 標示不可上傳');
  f.set('aiDisclosureConfirmed', 'true');
  const up = await s.req('POST', `/short-scripts/${id}/asset`, { token: tt, form: f });
  assert.ok([200, 201].includes(up.status), JSON.stringify(up.error));

  const asset = await s.waitFor(async () => {
    const list = (await s.req('GET', '/shorts/review', { token: tt })).data;
    return list.find((a) => a.sourceScriptId === id) || null;
  });
  const noNote = await s.req('POST', `/shorts/${asset._id}/review`, { token: tt, body: { decision: 'reject', reasons: [{ code: 'other' }], generationVersion: asset.generationVersion } });
  assert.equal(noNote.status, 400);
  const stale = await s.req('POST', `/shorts/${asset._id}/review`, { token: tt, body: { decision: 'approve', generationVersion: asset.generationVersion + 5 } });
  assert.equal(stale.status, 409);
  const ok = await s.req('POST', `/shorts/${asset._id}/review`, { token: tt, body: { decision: 'approve', generationVersion: asset.generationVersion } });
  assert.equal(ok.status, 200);

  // 審核可能早於 YouTube（模擬）上傳完成；上傳完成後系統自動上架
  const item = await s.waitFor(async () => (await s.req('GET', '/youtube/shorts', { token: st })).data.items.find((x) => x._id === asset._id) || null);
  assert.ok(item, '審核通過的短片出現在修課學生的短片牆');
  const st3 = await s.login(...DEMO.student3);
  const other = (await s.req('GET', '/youtube/shorts', { token: st3 })).data.items;
  assert.ok(!other.some((x) => x._id === asset._id), '未修課的學生看不到');
  assert.equal((await s.req('POST', `/youtube/shorts/${asset._id}/view`, { token: st })).status, 200);
  const detail = (await s.req('GET', `/short-scripts/${id}`, { token: tt })).data;
  assert.equal(detail.status, 'approved');
});

test('刪除課程：連帶移除修課紀錄與 FAQ', async () => {
  const c = await s.req('POST', '/courses', { token: tt, body: { title: '暫時課程', description: 'x', status: 'published' } });
  assert.equal(c.status, 201);
  await s.req('POST', `/courses/${c.data._id}/enrollments`, { token: tt, body: { email: DEMO.student[0] } });
  const del = await s.req('DELETE', `/courses/${c.data._id}`, { token: tt });
  assert.equal(del.status, 200);
  assert.equal(s.getDb().enrollments.find({ courseId: c.data._id }).length, 0);
  assert.equal((await s.req('GET', `/courses/${c.data._id}`, { token: tt })).status, 404);
});
