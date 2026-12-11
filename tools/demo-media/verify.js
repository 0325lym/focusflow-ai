'use strict';
/**
 * 檢查產生的示範影片：在無頭 Edge 用 <video> 實際解碼，確認長度、尺寸、可跳轉、有聲音，
 * 並把幾個時間點的畫面存成 PNG 供目視檢查。
 *   node tools/demo-media/verify.js [ai-2 ...] [--frames]
 */
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./cdp');

const ROOT = path.resolve(__dirname, '../..');
const MANIFEST = require(path.join(ROOT, 'backend/src/scripts/demoMedia.json'));
const args = process.argv.slice(2);
const keys = args.filter((a) => !a.startsWith('--'));
const FRAMES = args.includes('--frames');

async function main() {
  const browser = await launch();
  const blank = path.join(__dirname, '.work', 'verify.html');
  fs.mkdirSync(path.dirname(blank), { recursive: true });
  fs.writeFileSync(blank, '<!DOCTYPE html><body style="margin:0;background:#000"></body>');
  let failed = 0;
  try {
    await browser.open(blank);
    for (const [key, info] of Object.entries(MANIFEST.videos)) {
      if (keys.length && !keys.includes(key)) continue;
      const file = path.join(ROOT, 'backend/demo-media', info.file || '');
      if (!info.file || !fs.existsSync(file)) { console.log(`✗ ${key}：沒有影片檔`); failed += 1; continue; }
      const url = `file:///${file.replace(/\\/g, '/')}`;
      const times = FRAMES ? info.cues.filter((_, i) => i % 3 === 1).map((c) => c.start + 2) : [];
      const r = await browser.evaluate(`(async () => {
        const v = document.createElement('video');
        v.style.cssText = 'width:1280px;height:720px;display:block';
        v.muted = true; v.preload = 'auto'; v.src = ${JSON.stringify(url)};
        document.body.innerHTML = ''; document.body.appendChild(v);
        await new Promise((ok, bad) => { v.onloadedmetadata = ok; v.onerror = () => bad(new Error('無法載入：' + (v.error && v.error.message))); });
        const out = { duration: v.duration, width: v.videoWidth, height: v.videoHeight, seekable: v.seekable.length ? v.seekable.end(0) : 0, shots: [] };
        await v.play(); await new Promise((r) => setTimeout(r, 1500)); v.pause();
        out.audioBytes = v.webkitAudioDecodedByteCount; out.videoBytes = v.webkitVideoDecodedByteCount;
        window.__seek = async (t) => { v.currentTime = t; await new Promise((r) => { v.onseeked = r; }); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return v.currentTime; };
        const target = ${(info.durationSec * 0.6).toFixed(2)};
        out.seekOk = Math.abs((await window.__seek(target)) - target) < 0.5;
        return out;
      })()`);
      for (const t of times) {
        await browser.evaluate(`window.__seek(${t})`);
        r.shots.push([t, await browser.shot({ format: 'jpeg', quality: 85 })]);
      }
      r.lit = 1;
      const okDur = Math.abs(r.duration - info.durationSec) < 1;
      const ok = okDur && r.width === 1280 && r.height === 720 && r.seekOk && r.audioBytes > 0;
      if (!ok) failed += 1;
      const mb = (fs.statSync(file).size / 1048576).toFixed(2);
      console.log(`${ok ? '✓' : '✗'} ${key}：${r.duration.toFixed(1)}s（字幕軸 ${info.durationSec}s）${r.width}×${r.height}、${mb} MB、跳轉${r.seekOk ? '正常' : '失敗'}、聲音 ${r.audioBytes} bytes`);
      if (r.shots.length) {
        const dir = path.join(__dirname, '.work', key, 'frames');
        fs.mkdirSync(dir, { recursive: true });
        for (const [t, data] of r.shots) fs.writeFileSync(path.join(dir, `t${t.toFixed(1).padStart(6, '0')}.jpg`), data);
        console.log(`  畫面：${dir}`);
      }
    }
  } finally {
    await browser.close();
  }
  if (failed) { console.error(`${failed} 支影片有問題`); process.exit(1); }
}

main().catch((err) => { console.error(err); process.exit(1); });
