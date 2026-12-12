'use strict';
/**
 * 合成 30 秒展示影片：旁白（Windows 內建台灣中文語音）＋ capture.js 的真實系統畫面 → MP4。
 *   node tools/promo/capture.js            先擷取系統畫面（用資料庫副本，不影響現有資料）
 *   node tools/promo/build.js --preview    只輸出預覽圖
 *   node tools/promo/build.js              輸出 docs/focusflow-demo-30s.mp4 與封面圖
 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const { launch } = require('../demo-media/cdp');
const { readWav } = require('../demo-media/wav');
const { mux } = require('../demo-media/mp4');

const ROOT = path.resolve(__dirname, '../..');
const WORK = path.join(__dirname, '.work');
const OUT = path.join(ROOT, 'docs/focusflow-demo-30s.mp4');
const FPS = 30;
const AAC_BPS = 128000;
const args = process.argv.slice(2);
const script = JSON.parse(fs.readFileSync(path.join(__dirname, 'script.json'), 'utf8'));
const url = (p) => pathToFileURL(p).href;

/** 每句合成語音、去掉頭尾靜音，再放到 script.json 指定的時間點 */
function narration() {
  const dir = path.join(WORK, 'tts');
  fs.mkdirSync(dir, { recursive: true });
  const input = path.join(dir, 'in.json');
  fs.writeFileSync(input, JSON.stringify(script.lines.map((l) => ({ id: l.id, text: l.say }))), 'utf8');
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '../demo-media/tts.ps1'),
    '-InputJson', input, '-OutDir', dir, '-Voice', script.voice, '-Rate', String(script.rate)], { stdio: 'ignore' });
  let rate = 0;
  let pcm = null;
  script.lines.forEach((l, n) => {
    const w = readWav(path.join(dir, `${l.id}.wav`));
    if (w.channels !== 1) throw new Error('預期單聲道語音');
    rate = w.sampleRate;
    pcm = pcm || Buffer.alloc(Math.round(script.durationSec * rate) * 2);
    const count = Math.floor(w.data.length / 2);
    let a = 0;
    let b = count - 1;
    while (a < b && Math.abs(w.data.readInt16LE(a * 2)) < 300) a += 1;
    while (b > a && Math.abs(w.data.readInt16LE(b * 2)) < 300) b -= 1;
    a = Math.max(0, a - Math.round(rate * 0.04));
    b = Math.min(count - 1, b + Math.round(rate * 0.12));
    const end = l.at + (b - a) / rate;
    const limit = script.lines[n + 1] ? script.lines[n + 1].at : script.durationSec;
    if (end > limit) throw new Error(`旁白「${l.say}」到 ${end.toFixed(2)} 秒，超過下一句的 ${limit} 秒`);
    w.data.copy(pcm, Math.round(l.at * rate) * 2, a * 2, (b + 1) * 2);
    console.log(`${l.at.toFixed(2).padStart(5)}–${end.toFixed(2).padStart(5)}  ${l.say}`);
  });
  return { pcm, rate };
}

/** 16 kHz 單聲道 → 48 kHz 立體聲（加窗 sinc 內插），AAC 需要 */
function to48kStereo({ pcm, rate }) {
  const k = 48000 / rate;
  if (!Number.isInteger(k)) throw new Error(`不支援的取樣率：${rate}`);
  const HALF = 16;
  const phases = Array.from({ length: k }, (_, p) => {
    const taps = Array.from({ length: HALF * 2 }, (__, i) => {
      const x = i - HALF + 1 - p / k;
      return (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos((Math.PI * x) / HALF));
    });
    const sum = taps.reduce((a, b) => a + b, 0);
    return taps.map((v) => v / sum);
  });
  const n = pcm.length / 2;
  const src = new Int16Array(n);
  for (let i = 0; i < n; i += 1) src[i] = pcm.readInt16LE(i * 2);
  const dst = Buffer.alloc(n * k * 4);
  for (let i = 0; i < n * k; i += 1) {
    const at = Math.floor(i / k) - HALF + 1;
    let v = 0;
    phases[i % k].forEach((c, j) => { v += c * (src[at + j] || 0); });
    const s = Math.max(-32768, Math.min(32767, Math.round(v)));
    dst.writeInt16LE(s, i * 4);
    dst.writeInt16LE(s, i * 4 + 2);
  }
  return dst;
}

async function main() {
  const audio = { pcm: to48kStereo(narration()), rate: 48000 };
  const meta = JSON.parse(fs.readFileSync(path.join(WORK, 'shots.json'), 'utf8'));
  const shotDir = path.join(WORK, 'shots');
  const media = path.join(ROOT, 'backend/demo-media');
  const data = {
    ...meta,
    lines: script.lines,
    files: Object.fromEntries(fs.readdirSync(shotDir).map((f) => [f.replace('.jpg', ''), url(path.join(shotDir, f))])),
    posters: fs.readdirSync(media).filter((f) => f.endsWith('.jpg')).sort().map((f) => url(path.join(media, f))),
  };
  const b = await launch({ width: 1920, height: 1080 });
  try {
    await b.open(path.join(__dirname, 'stage.html'));
    await b.evaluate(`setup(${JSON.stringify(data)})`);
    if (args.includes('--preview')) {
      const dir = path.join(WORK, 'preview');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const arg = args.find((x) => x.startsWith('--at='));
      const times = arg ? arg.slice(5).split(',').map(Number) : [1, 2.6, 4, 5.4, 6.6, 8, 9.8, 11.4, 12.6, 14.9, 16.4, 18, 19.3, 20.6, 22.2, 24.2, 26.2, 28.5];
      for (const t of times) {
        await b.evaluate(`render(${t})`);
        fs.writeFileSync(path.join(dir, `t${t.toFixed(2).padStart(5, '0')}.jpg`), await b.shot({ format: 'jpeg', quality: 88 }));
      }
      console.log(`預覽圖 ${times.length} 張：${path.relative(ROOT, dir)}`);
      return;
    }
    await b.evaluate(fs.readFileSync(path.join(__dirname, '../demo-media/encode-page.js'), 'utf8'));
    await b.evaluate(`FFENC.init({ width: 1920, height: 1080, fps: ${FPS}, quantizer: 22, bitrate: 6000000, audioRate: ${audio.rate}, channels: 2, audioBitrate: ${AAC_BPS}, codec: 'avc1.640028', audioCodec: 'mp4a.40.2' })`);
    await b.evaluate(`FFENC.addAudio(${JSON.stringify(audio.pcm.toString('base64'))}, ${audio.rate}, 2)`);
    const video = [];
    const sound = [];
    let avcC = null;
    let aacConfig = null;
    const collect = async () => {
      const d = await b.evaluate('FFENC.drain()');
      video.push(...d.video);
      sound.push(...d.audio);
      avcC = d.avcC || avcC;
      aacConfig = d.opusHead || aacConfig; // 編碼器給的聲音設定（AAC 為 AudioSpecificConfig）
    };
    const frames = script.durationSec * FPS;
    for (let f = 0; f < frames; f += 1) {
      await b.evaluate(`render(${(f / FPS).toFixed(4)})`);
      const jpg = await b.shot({ format: 'jpeg', quality: 95 });
      await b.evaluate(`FFENC.addFrame('${jpg.toString('base64')}', ${f}, ${f % (FPS * 2) === 0})`);
      if (f === Math.round(28.5 * FPS)) fs.writeFileSync(OUT.replace('.mp4', '.jpg'), jpg);
      if (f % 60 === 59) { await collect(); console.log(`${Math.round((f / frames) * 100)}%`); }
    }
    await b.evaluate('FFENC.finish()');
    await collect();
    if (!aacConfig) throw new Error('編碼器沒有輸出 AAC 設定');
    if (!avcC || video.length !== frames) throw new Error(`影格數不符：${video.length}/${frames}`);
    fs.writeFileSync(OUT, mux({
      video: { width: 1920, height: 1080, timescale: 90000, avcC: Buffer.from(avcC, 'base64'), samples: video.map((c) => ({ data: Buffer.from(c.b64, 'base64'), duration: 90000 / FPS, key: c.key })) },
      audio: {
        channels: 2, aac: { config: Buffer.from(aacConfig, 'base64'), bitrate: AAC_BPS },
        // AAC 每個 sample 固定 1024 點；超過片長的部分不放
        samples: sound.slice(0, Math.floor((script.durationSec * 48000) / 1024)).map((c) => ({ data: Buffer.from(c.b64, 'base64'), duration: 1024 })),
      },
    }));
    console.log(`完成 ${path.relative(ROOT, OUT)}（${(fs.statSync(OUT).size / 1048576).toFixed(1)} MB）`);
  } finally {
    await b.close();
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
