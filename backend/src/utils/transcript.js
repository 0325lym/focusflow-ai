'use strict';
/**
 * 逐字稿解析與切段（對應 AI Pipeline 的 STT 輸出與 segment 切分）。
 * 支援 SRT、WebVTT，以及每行帶時間碼的純文字（[mm:ss] 或 hh:mm:ss）。
 * 切段規則（表 7-2-3）：每段字數 ≤220、句數 ≤6、時長 ≤45 秒，相鄰片段不重疊。
 */
const { splitSentences } = require('./text');

function parseTimestamp(ts) {
  const m = String(ts).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!m) return null;
  const h = Number(m[1] || 0); const mi = Number(m[2]); const s = Number(m[3]);
  const ms = m[4] ? Number(m[4].padEnd(3, '0')) : 0;
  return h * 3600 + mi * 60 + s + ms / 1000;
}

function cleanCueText(t) {
  return t.replace(/<[^>]+>/g, '').replace(/\{\\[^}]+\}/g, '').replace(/\s+/g, ' ').trim();
}

function parseSrtOrVtt(raw) {
  const text = String(raw).replace(/^﻿/, '').replace(/\r/g, '');
  const blocks = text.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx < 0) continue;
    const [a, b] = lines[idx].split('-->').map((s) => s.trim().split(/\s+/)[0]);
    const start = parseTimestamp(a); const end = parseTimestamp(b);
    if (start === null || end === null) continue;
    const body = cleanCueText(lines.slice(idx + 1).join(' '));
    if (!body) continue;
    cues.push({ start, end: Math.max(end, start + 0.1), text: body });
  }
  return cues;
}

function parseTimedText(raw) {
  const lines = String(raw).replace(/^﻿/, '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const timed = [];
  const re = /^\[?((?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\]?\s*[-–:：]?\s*(.+)$/;
  let anyTimed = false;
  for (const line of lines) {
    const m = line.match(re);
    if (m) { anyTimed = true; timed.push({ start: parseTimestamp(m[1]), text: m[2].trim() }); } else if (timed.length) {
      timed[timed.length - 1].text += ` ${line}`;
    } else timed.push({ start: null, text: line });
  }
  if (!anyTimed) {
    // 無時間碼：以每秒約 4 字估算時間軸
    let t = 0;
    const cues = [];
    for (const sentence of splitSentences(lines.join('\n'))) {
      const dur = Math.max(2, [...sentence].length / 4);
      cues.push({ start: t, end: t + dur, text: sentence });
      t += dur;
    }
    return cues;
  }
  const cues = [];
  for (let i = 0; i < timed.length; i += 1) {
    const cur = timed[i];
    if (cur.start === null) continue;
    const next = timed.slice(i + 1).find((x) => x.start !== null);
    const end = next ? next.start : cur.start + Math.max(2, [...cur.text].length / 4);
    cues.push({ start: cur.start, end: Math.max(end, cur.start + 0.5), text: cur.text });
  }
  return cues;
}

function parseTranscript(raw, filename = '') {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.srt') || lower.endsWith('.vtt') || /-->/.test(raw)) {
    const cues = parseSrtOrVtt(raw);
    if (cues.length) return cues;
  }
  return parseTimedText(raw);
}

/** 將 cue 依句讀再細分（保留 cue 時間範圍，依字數比例分配時間） */
function cuesToSentences(cues) {
  const out = [];
  for (const cue of cues) {
    const parts = splitSentences(cue.text);
    if (parts.length <= 1) { out.push({ ...cue }); continue; }
    const total = parts.reduce((n, p) => n + [...p].length, 0) || 1;
    let t = cue.start;
    for (const p of parts) {
      const dur = ((cue.end - cue.start) * [...p].length) / total;
      out.push({ start: t, end: t + dur, text: p });
      t += dur;
    }
  }
  return out;
}

function segmentTranscript(cues, opts = {}) {
  const maxChars = opts.maxChars || 220;
  const maxSentences = opts.maxSentences || 6;
  const maxSeconds = opts.maxSeconds || 45;
  const sentences = cuesToSentences(cues).filter((s) => s.text);
  const segments = [];
  let cur = null;
  const flush = () => {
    if (cur && cur.parts.length) {
      segments.push({
        startSec: Math.round(cur.start * 100) / 100,
        endSec: Math.round(cur.end * 100) / 100,
        text: cur.parts.join(cur.parts.some((p) => /[a-z]$/i.test(p)) ? ' ' : ''),
        sentenceCount: cur.parts.length,
      });
    }
    cur = null;
  };
  for (const s of sentences) {
    const len = [...s.text].length;
    if (cur) {
      const wouldChars = cur.chars + len;
      const wouldDur = s.end - cur.start;
      if (wouldChars > maxChars || cur.parts.length + 1 > maxSentences || wouldDur > maxSeconds) flush();
    }
    if (!cur) cur = { start: s.start, end: s.end, parts: [], chars: 0 };
    cur.parts.push(s.text);
    cur.chars += len;
    cur.end = Math.max(cur.end, s.end);
  }
  flush();
  return segments.map((seg, i) => ({ ...seg, order: i }));
}

module.exports = { parseTranscript, segmentTranscript, parseTimestamp };
