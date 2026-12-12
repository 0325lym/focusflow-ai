'use strict';
/**
 * 產生示範課程的動畫講解影片（開發工具，只在 Windows 上執行一次，成品 commit 進 repo）：
 *   1. 旁白：Windows 內建的台灣中文語音（tts.ps1），每句一個 WAV，量出真實長度 → 字幕時間軸
 *   2. 分鏡：Gemini 依旁白為每個片段設計一幕（版型＋畫面文字），存在 storyboards/，之後重跑沿用
 *   3. 畫面：無頭 Edge 開 renderer.html，逐格 render(t) 截圖
 *   4. 編碼：瀏覽器內建 WebCodecs 編成 H.264＋Opus，再由 mp4.js 封裝成 MP4（backend/demo-media/），不需要 ffmpeg
 *   5. 寫入 backend/src/scripts/demoMedia.json：示範資料用這裡的時間軸與影片檔
 *
 * 用法（在 repo 根目錄）：
 *   node tools/demo-media/generate.js                 全部影片
 *   node tools/demo-media/generate.js ai-2 cv-1       只做指定影片
 *   node tools/demo-media/generate.js --preview ai-2  只輸出幾張預覽圖，不編碼
 *   node tools/demo-media/generate.js --posters       只重做封面圖（播放前顯示），不編碼
 *   選項：--fps=20、--kbps=400、--voice=Yating、--redo-storyboard
 *   需要：Windows（旁白語音）、Edge 或 Chrome
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const BACKEND = path.join(ROOT, 'backend');
const config = require(path.join(BACKEND, 'src/config'));
const content = require(path.join(BACKEND, 'src/scripts/demoContent'));
const { segmentTranscript } = require(path.join(BACKEND, 'src/utils/transcript'));
const { textHash } = require(path.join(BACKEND, 'src/scripts/demoMedia'));
const { readWav, concatWav } = require('./wav');
const { buildStoryboard } = require('./storyboard');
const { launch } = require('./cdp');
const { mux } = require('./mp4');

const args = process.argv.slice(2);
const opt = (name, def) => { const a = args.find((x) => x.startsWith(`--${name}=`)); return a ? a.split('=')[1] : def; };
const FPS = Number(opt('fps', 20));
const QUANTIZER = Number(opt('q', 30));
const KBPS = Number(opt('kbps', 400));
const KEY_EVERY = 5; // 秒
const VOICE = opt('voice', 'Yating');
const PREVIEW = args.includes('--preview');
const POSTERS = args.includes('--posters');
const REDO_STORY = args.includes('--redo-storyboard');
const only = args.filter((a) => !a.startsWith('--'));

const INTRO = 2.4;
const GAP = 0.45;
const TAIL = 2.2;
const WORK = path.join(__dirname, '.work');
const STORY_DIR = path.join(__dirname, 'storyboards');
const OUT_DIR = path.join(BACKEND, 'demo-media');
const MANIFEST = path.join(BACKEND, 'src/scripts/demoMedia.json');

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

function tts(key, sentences) {
  const dir = path.join(WORK, key);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = hash(`${VOICE}|${sentences.join('\n')}`);
  const stampFile = path.join(dir, 'tts.stamp');
  const ok = fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === stamp
    && sentences.every((_, i) => fs.existsSync(path.join(dir, `${String(i).padStart(3, '0')}.wav`)));
  if (!ok) {
    const input = path.join(dir, 'sentences.json');
    fs.writeFileSync(input, JSON.stringify(sentences.map((text, i) => ({ id: String(i).padStart(3, '0'), text }))), 'utf8');
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'tts.ps1'),
      '-InputJson', input, '-OutDir', dir, '-Voice', VOICE], { stdio: 'inherit' });
    fs.writeFileSync(stampFile, stamp);
  }
  const clips = sentences.map((_, i) => readWav(path.join(dir, `${String(i).padStart(3, '0')}.wav`)));
  const { spans, durationSec } = concatWav(clips, { lead: INTRO, gap: GAP, tail: TAIL }, path.join(dir, 'narration.wav'));
  return { cues: spans.map((s, i) => ({ ...s, text: sentences[i] })), durationSec, wav: path.join(dir, 'narration.wav') };
}

function sceneRanges(cues) {
  const segs = segmentTranscript(cues, {
    maxChars: config.pipeline.segmentMaxChars, maxSentences: config.pipeline.segmentMaxSentences, maxSeconds: config.pipeline.segmentMaxSeconds,
  });
  let first = 0;
  return segs.map((s) => { const r = { first, last: first + s.sentenceCount - 1 }; first += s.sentenceCount; return r; });
}

async function storyboard(key, course, video, sentences, ranges) {
  fs.mkdirSync(STORY_DIR, { recursive: true });
  const file = path.join(STORY_DIR, `${key}.json`);
  const stamp = hash(`${sentences.join('\n')}|${JSON.stringify(ranges)}`);
  if (!REDO_STORY && fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.stamp === stamp) return saved;
    console.log(`[${key}] 旁白或分段改變，重新設計分鏡`);
  }
  const gemini = config.ai.useGeminiAnswer ? require(path.join(BACKEND, 'src/services/gemini.client')) : null;
  const sb = await buildStoryboard({
    courseTitle: course.title, videoTitle: video.title, sentences, ranges,
    generate: gemini ? (p) => gemini.generate(p) : null, model: config.ai.geminiAnswerModel,
  });
  const saved = { stamp, ...sb };
  fs.writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`, 'utf8');
  console.log(`[${key}] 分鏡：${sb.source}（${sb.scenes.map((s) => s.layout).join('、')}）`);
  return saved;
}

async function renderVideo(browser, key, data, wav) {
  await browser.evaluate(`setData(${JSON.stringify(data)}); render(0); true`);
  if (PREVIEW) {
    const dir = path.join(WORK, key, 'preview');
    fs.mkdirSync(dir, { recursive: true });
    const times = [1.2, ...data.scenes.flatMap((s) => {
      const lastItem = s.items.length ? data.cues[s.items[s.items.length - 1].at] : data.cues[s.last];
      return [data.cues[s.first].start + 1.2, lastItem.start + 2.5];
    })];
    for (const t of times) {
      await browser.evaluate(`render(${t}); true`);
      fs.writeFileSync(path.join(dir, `t${String(t.toFixed(1)).padStart(6, '0')}.png`), await browser.shot({ format: 'png' }));
    }
    console.log(`[${key}] 預覽圖：${dir}`);
    return null;
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // 封面圖：片頭標題完全出現時的畫面（播放前播放器顯示這張，不會是一片空白）
  await browser.evaluate(`render(${(INTRO * 0.75).toFixed(2)}); true`);
  fs.writeFileSync(path.join(OUT_DIR, `${key}.jpg`), await browser.shot({ format: 'jpeg', quality: 82 }));
  if (POSTERS) { console.log(`[${key}] 封面圖完成`); return null; }
  const out = path.join(OUT_DIR, `${key}.mp4`);
  const wavInfo = readWav(wav);
  const encInfo = await browser.evaluate(`FFENC.init({ width: 1280, height: 720, fps: ${FPS}, quantizer: ${QUANTIZER}, bitrate: ${KBPS * 1000}, audioRate: ${wavInfo.sampleRate}, channels: ${wavInfo.channels}, audioBitrate: 24000 })`);
  if (!encInfo.useQuantizer) console.warn(`[${key}] 編碼器不支援固定品質模式，改用 VBR`);
  await browser.evaluate(`FFENC.addAudio(${JSON.stringify(wavInfo.data.toString('base64'))}, ${wavInfo.sampleRate}, ${wavInfo.channels})`);
  const videoChunks = [];
  const audioChunks = [];
  let avcC = null;
  let opusHead = null;
  const collect = async () => {
    const d = await browser.evaluate('FFENC.drain()');
    videoChunks.push(...d.video);
    audioChunks.push(...d.audio);
    avcC = d.avcC || avcC;
    opusHead = d.opusHead || opusHead;
  };
  const frames = Math.ceil(data.durationSec * FPS);
  const t0 = Date.now();
  for (let f = 0; f < frames; f += 1) {
    await browser.evaluate(`render(${(f / FPS).toFixed(4)}); true`);
    const jpg = await browser.shot({ format: 'jpeg', quality: 92 });
    await browser.evaluate(`FFENC.addFrame('${jpg.toString('base64')}', ${f}, ${f % (FPS * KEY_EVERY) === 0})`);
    if (f % (FPS * 10) === 0) {
      await collect();
      process.stdout.write(`\r[${key}] ${Math.round((f / frames) * 100)}%`);
    }
  }
  await browser.evaluate('FFENC.finish()');
  await collect();
  if (!avcC) throw new Error('編碼器沒有輸出 avcC');
  if (videoChunks.length !== frames) throw new Error(`影格數不符：${videoChunks.length}/${frames}`);
  const vts = 90000;
  const head = opusHead ? Buffer.from(opusHead, 'base64') : null;
  const preSkip = head && head.toString('ascii', 0, 8) === 'OpusHead' ? head.readUInt16LE(10) : 312;
  const audioSamples = audioChunks.map((c, i) => {
    const next = audioChunks[i + 1];
    const us = c.dur || (next ? next.ts - c.ts : 20000);
    return { data: Buffer.from(c.b64, 'base64'), duration: Math.round((us * 48000) / 1e6) };
  });
  const mp4 = mux({
    video: {
      width: 1280, height: 720, timescale: vts, avcC: Buffer.from(avcC, 'base64'),
      samples: videoChunks.map((c) => ({ data: Buffer.from(c.b64, 'base64'), duration: vts / FPS, key: c.key })),
    },
    audio: { channels: wavInfo.channels, preSkip, inputSampleRate: wavInfo.sampleRate, samples: audioSamples },
  });
  fs.writeFileSync(out, mp4);
  const mb = (mp4.length / 1048576).toFixed(2);
  console.log(`\r[${key}] 完成 ${path.relative(ROOT, out)}（${data.durationSec}s、${mb} MB、${Math.round((Date.now() - t0) / 1000)} 秒）`);
  return `${key}.mp4`;
}

async function main() {
  const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : { videos: {} };
  const jobs = [];
  for (const course of content) {
    course.videos.forEach((video, i) => {
      const key = `${course.key}-${i + 1}`;
      if (!only.length || only.includes(key)) jobs.push({ key, course, video });
    });
  }
  if (!jobs.length) throw new Error(`沒有符合的影片：${only.join(', ')}`);
  const browser = await launch();
  try {
    await browser.open(path.join(__dirname, 'renderer.html'));
    if (!PREVIEW && !POSTERS) await browser.evaluate(fs.readFileSync(path.join(__dirname, 'encode-page.js'), 'utf8'));
    for (const { key, course, video } of jobs) {
      const sentences = video.sentences;
      const { cues, durationSec, wav } = tts(key, sentences);
      const ranges = sceneRanges(cues);
      const sb = await storyboard(key, course, video, sentences, ranges);
      const [lectureLabel, lectureTitle] = video.title.includes('：') ? video.title.split('：') : ['', video.title];
      const data = {
        courseTitle: course.title, videoTitle: video.title, lectureLabel, lectureTitle,
        intro: INTRO, durationSec, cues, scenes: sb.scenes,
      };
      const file = await renderVideo(browser, key, data, wav);
      const prev = manifest.videos[key];
      manifest.videos[key] = {
        file: file || (prev && prev.textHash === textHash(sentences) ? prev.file : null),
        durationSec, voice: `Microsoft ${VOICE}`, storyboard: sb.source, textHash: textHash(sentences), cues,
      };
    }
  } finally {
    await browser.close();
  }
  manifest.generatedAt = new Date().toISOString();
  manifest.note = '由 tools/demo-media/generate.js 產生：旁白為 Windows 內建台灣中文語音，分鏡由 Gemini 撰寫，畫面為程式繪製的動畫';
  fs.writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 1)}\n`, 'utf8');
  console.log(`已更新 ${path.relative(ROOT, MANIFEST)}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
