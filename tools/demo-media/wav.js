'use strict';
/** 讀寫 16-bit PCM WAV：取得每句旁白長度，再把各句接成一條旁白音軌（句間補靜音）。 */
const fs = require('node:fs');

function readWav(file) {
  const b = fs.readFileSync(file);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`不是 WAV：${file}`);
  let off = 12;
  let fmt = null;
  let data = null;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      fmt = { format: b.readUInt16LE(body), channels: b.readUInt16LE(body + 2), sampleRate: b.readUInt32LE(body + 4), bits: b.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      data = b.subarray(body, Math.min(b.length, body + size));
    }
    off = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error(`WAV 缺少 fmt 或 data：${file}`);
  if (fmt.format !== 1 || fmt.bits !== 16) throw new Error(`只支援 16-bit PCM：${file}`);
  const bytesPerSec = fmt.sampleRate * fmt.channels * 2;
  return { ...fmt, data, bytesPerSec, durationSec: data.length / bytesPerSec };
}

/**
 * 依序接上各段 PCM，回傳每段在成品中的起訖秒數。
 * @param {{data:Buffer}[]} clips 同取樣率、同聲道數
 * @param {{lead:number, gap:number, tail:number}} pad 片頭靜音、句間靜音、片尾靜音（秒）
 */
function concatWav(clips, { lead = 0, gap = 0, tail = 0 } = {}, outFile) {
  const { sampleRate, channels, bytesPerSec } = clips[0];
  const silence = (sec) => Buffer.alloc(Math.round(sec * sampleRate) * channels * 2);
  const parts = [silence(lead)];
  const spans = [];
  let t = lead;
  clips.forEach((c, i) => {
    if (c.sampleRate !== sampleRate || c.channels !== channels) throw new Error('各句 WAV 格式不一致');
    const dur = c.data.length / bytesPerSec;
    spans.push({ start: round2(t), end: round2(t + dur) });
    parts.push(c.data);
    t += dur;
    if (i < clips.length - 1) { parts.push(silence(gap)); t += gap; }
  });
  parts.push(silence(tail));
  t += tail;
  const pcm = Buffer.concat(parts);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(bytesPerSec, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(outFile, Buffer.concat([header, pcm]));
  return { spans, durationSec: round2(t) };
}

function round2(n) { return Math.round(n * 100) / 100; }

module.exports = { readWav, concatWav };
