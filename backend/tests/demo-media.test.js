'use strict';
/** 示範課程的動畫影片：示範資料要用影片旁白的真實時間軸，播放器拿到可播放的影片網址 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers');

let s;
test.before(async () => { s = await startServer(); });
test.after(async () => { await s?.close(); });

const SENTENCES = ['第一句旁白。', '第二句旁白。'];

test('demoMediaFor：旁白文字沒變才使用影片的時間軸', () => {
  const { demoMediaFor, textHash } = require('../src/scripts/demoMedia');
  const entry = { file: 'x-1.mp4', durationSec: 12.34, textHash: textHash(SENTENCES), cues: [{ start: 2.4, end: 5, text: SENTENCES[0] }, { start: 5.5, end: 9, text: SENTENCES[1] }] };
  const manifest = { videos: { 'x-1': entry } };

  const hit = demoMediaFor('x-1', SENTENCES, manifest);
  assert.equal(hit.mediaFile, 'x-1.mp4');
  assert.equal(hit.durationSec, 13, '影片長度無條件進位到整秒');
  assert.deepEqual(hit.cues.map((c) => c.start), [2.4, 5.5]);

  assert.equal(demoMediaFor('x-1', ['改過的旁白。', '第二句旁白。'], manifest), null, '旁白改過就不能沿用舊影片');
  assert.equal(demoMediaFor('x-2', SENTENCES, manifest), null);
  assert.equal(demoMediaFor('x-1', SENTENCES, { videos: { 'x-1': { ...entry, file: null } } }), null, '只有預覽、沒有影片檔時不使用');
});

test('示範影片：每支示範影片都有動畫影片，片段時間與旁白一致，播放器拿到影片網址', () => {
  const config = require('../src/config');
  const manifest = require('../src/scripts/demoMedia.json');
  const { playbackOf } = require('../src/services/video.service');
  const db = s.getDb();
  const demos = db.videos.scan((v) => v.demo);
  assert.ok(demos.length >= 8, `示範影片只有 ${demos.length} 支`);
  for (const v of demos) {
    const file = v.source.mediaFile;
    assert.ok(file, `${v.title} 沒有動畫影片`);
    const entry = Object.values(manifest.videos).find((e) => e.file === file);
    assert.ok(entry, `${file} 不在 demoMedia.json`);
    const segs = db.segments.scan({ videoId: v._id }).sort((a, b) => a.order - b.order);
    assert.equal(segs[0].startSec, entry.cues[0].start, `${v.title} 第一段的開始時間應等於旁白第一句`);
    assert.equal(segs[segs.length - 1].endSec, entry.cues[entry.cues.length - 1].end);
    assert.equal(v.durationSec, Math.ceil(entry.durationSec));
    const poster = file.replace(/\.mp4$/, '.jpg');
    assert.deepEqual(playbackOf(v), { kind: 'file', url: `/demo-media/${file}`, poster: `/demo-media/${poster}` });
    assert.ok(fs.existsSync(path.join(config.demoMediaDir, poster)), `${v.title} 沒有封面圖`);
  }
});

test('示範影片檔：/demo-media 支援分段下載（瀏覽器跳轉時需要）', async () => {
  const manifest = require('../src/scripts/demoMedia.json');
  const file = Object.values(manifest.videos).find((e) => e.file).file;
  const res = await fetch(`${s.origin}/demo-media/${file}`, { headers: { Range: 'bytes=0-99' } });
  assert.equal(res.status, 206);
  assert.match(res.headers.get('content-type'), /video\/mp4/);
  assert.equal((await res.arrayBuffer()).byteLength, 100);
  const missing = await fetch(`${s.origin}/demo-media/not-here.mp4`);
  assert.equal(missing.status, 404);
});
