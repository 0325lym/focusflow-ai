'use strict';
/**
 * 檢查成品：在無頭 Edge 實際解碼 docs/focusflow-demo-30s.mp4，確認長度、尺寸、可跳轉，
 * 而且每句旁白的時段有聲音、句與句之間是安靜的；另存幾張解碼後的畫面供目視檢查。
 *   node tools/promo/verify.js
 */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { launch } = require('../demo-media/cdp');
const script = require('./script.json');

const FILE = path.resolve(__dirname, '../../docs/focusflow-demo-30s.mp4');
const DIR = path.join(__dirname, '.work/verify');

async function main() {
  const body = fs.readFileSync(FILE);
  const server = http.createServer((req, res) => {
    if (req.url !== '/v.mp4') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<body style="margin:0;background:#000">'); return; }
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const a = m ? Number(m[1]) : 0;
    const b = m && m[2] ? Number(m[2]) : body.length - 1;
    res.writeHead(m ? 206 : 200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1, ...(m ? { 'Content-Range': `bytes ${a}-${b}/${body.length}` } : {}) });
    res.end(body.subarray(a, b + 1));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const b = await launch({ width: 1920, height: 1080 });
  const errors = [];
  try {
    await b.open(`http://127.0.0.1:${server.address().port}/`);
    const info = await b.evaluate(`(async () => {
      const buf = await (await fetch('/v.mp4')).arrayBuffer();
      const a = await new OfflineAudioContext(1, 48000, 48000).decodeAudioData(buf);
      const d = a.getChannelData(0), n = Math.floor(a.sampleRate / 10), rms = [];
      for (let i = 0; i + n <= d.length; i += n) { let s = 0; for (let k = i; k < i + n; k += 1) s += d[k] * d[k]; rms.push(Math.sqrt(s / n)); }
      let peak = 0; for (const x of d) peak = Math.max(peak, Math.abs(x));
      const v = document.createElement('video'); v.muted = true; v.src = '/v.mp4'; v.style.cssText = 'width:1920px;height:1080px;display:block'; document.body.append(v); window.v = v;
      await new Promise((ok, no) => { v.oncanplaythrough = ok; v.onerror = () => no(new Error(v.error.message)); });
      await v.play(); await new Promise((r) => setTimeout(r, 2000)); const played = v.currentTime; const q = v.getVideoPlaybackQuality(); v.pause();
      return { duration: v.duration, w: v.videoWidth, h: v.videoHeight, played, decoded: q.totalVideoFrames, audio: a.duration, peak, rms };
    })()`);
    const level = (from, to) => { const x = info.rms.slice(Math.ceil(from * 10), Math.floor(to * 10)); return x.reduce((s, y) => s + y, 0) / x.length; };
    console.log(`影片 ${info.duration.toFixed(2)} 秒、${info.w}×${info.h}；聲音 ${info.audio.toFixed(2)} 秒、最大音量 ${info.peak.toFixed(2)}；播放 2 秒解碼 ${info.decoded} 格`);
    if (Math.abs(info.duration - script.durationSec) > 0.1) errors.push('長度不是 30 秒');
    if (info.w !== 1920 || info.h !== 1080) errors.push('尺寸不對');
    if (info.played < 1) errors.push('無法播放');
    if (info.peak >= 0.999) errors.push('聲音破音');
    for (const l of script.lines) {
      const on = level(l.at + 0.1, l.at + 2.2);
      const before = level(Math.max(0, l.at - 0.3), l.at - 0.02);
      if (!(on > 0.02) || !(before < on / 5)) errors.push(`旁白時間不對：${l.say}（${on.toFixed(3)}／${before.toFixed(3)}）`);
    }
    fs.rmSync(DIR, { recursive: true, force: true });
    fs.mkdirSync(DIR, { recursive: true });
    for (const t of [0.1, 2.5, 5.5, 9.5, 13, 16.5, 20.5, 24.5, 29.9]) {
      await b.evaluate(`new Promise((r) => { v.onseeked = () => requestAnimationFrame(() => requestAnimationFrame(() => r(true))); v.currentTime = ${t}; })`);
      fs.writeFileSync(path.join(DIR, `t${t.toFixed(1).padStart(4, '0')}.jpg`), await b.shot({ format: 'jpeg', quality: 92 }));
    }
  } finally {
    await b.close();
    server.close();
  }
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  console.log('✓ 全部通過');
}
main().catch((err) => { console.error(err); process.exit(1); });
