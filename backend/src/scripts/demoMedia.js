'use strict';
/**
 * 示範課程的動畫影片（由 tools/demo-media/generate.js 產生，影片在 backend/demo-media/）。
 * demoMedia.json 記錄每支影片的旁白時間軸；示範資料用這個時間軸切片段，字幕、引用時間點才會和影片對得上。
 */
const crypto = require('node:crypto');

let manifest = { videos: {} };
try {
  manifest = require('./demoMedia.json');
} catch {
  // 還沒產生過影片：示範資料改用估計的時間軸、逐字稿模式播放
}

/** 旁白文字的指紋：文字改過就不能再沿用舊影片 */
function textHash(sentences) {
  return crypto.createHash('sha256').update(sentences.join('\n')).digest('hex').slice(0, 16);
}

/**
 * @param {string} key 例如 ai-2（課程代號-第幾支影片）
 * @param {string[]} sentences 這支影片的旁白
 * @returns {{ mediaFile: string, durationSec: number, cues: {start:number,end:number,text:string}[] } | null}
 */
function demoMediaFor(key, sentences, m = manifest) {
  const e = m && m.videos && m.videos[key];
  if (!e || !e.file || !Array.isArray(e.cues) || e.cues.length !== sentences.length) return null;
  if (e.textHash !== textHash(sentences)) return null;
  return {
    mediaFile: e.file,
    durationSec: Math.ceil(e.durationSec),
    cues: e.cues.map((c, i) => ({ start: c.start, end: c.end, text: sentences[i] })),
  };
}

module.exports = { demoMediaFor, textHash };
