'use strict';
/**
 * 檔案實際格式檢查（mediaIntegrity / avatar 簽章判斷）。
 * 不信任副檔名與宣告的 MIME，直接讀檔頭判斷。
 */
const fs = require('node:fs');

function readHead(filePath, n = 64) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(n);
    const read = fs.readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, read);
  } finally { fs.closeSync(fd); }
}

/** 影像簽章：回傳 'image/jpeg' | 'image/png' | 'image/webp' | null */
function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

/**
 * 影片容器結構檢查：MP4/MOV 逐一走訪頂層 box，須含 ftyp 與 moov（或 mdat），
 * box 長度須與檔案大小一致；MKV/WebM 檢查 EBML 標頭。
 * 回傳 { ok, container, reason }
 */
function inspectVideoContainer(filePath) {
  let stat;
  try { stat = fs.statSync(filePath); } catch { return { ok: false, reason: '檔案不存在' }; }
  if (stat.size < 16) return { ok: false, reason: '檔案過小，不是有效的影片' };
  const head = readHead(filePath, 16);
  if (head.readUInt32BE(0) === 0x1a45dfa3) return { ok: true, container: 'mkv' };
  if (head.subarray(4, 8).toString('ascii') !== 'ftyp') {
    return { ok: false, reason: '不是 MP4、MOV 或 MKV 影片' };
  }
  const brand = head.subarray(8, 12).toString('ascii');
  const container = brand.startsWith('qt') ? 'mov' : 'mp4';
  const fd = fs.openSync(filePath, 'r');
  try {
    let offset = 0;
    const seen = new Set();
    const hdr = Buffer.alloc(16);
    let guard = 0;
    while (offset < stat.size && guard < 10000) {
      guard += 1;
      const r = fs.readSync(fd, hdr, 0, 16, offset);
      if (r < 8) return { ok: false, container, reason: '影片結構不完整（box 標頭截斷）' };
      let size = hdr.readUInt32BE(0);
      const type = hdr.subarray(4, 8).toString('latin1');
      if (size === 1) {
        if (r < 16) return { ok: false, container, reason: '影片結構不完整' };
        size = Number(hdr.readBigUInt64BE(8));
      } else if (size === 0) {
        size = stat.size - offset;
      }
      if (size < 8) return { ok: false, container, reason: `影片結構損壞（${type} 長度錯誤）` };
      if (offset + size > stat.size) return { ok: false, container, reason: '檔案結構損壞或上傳不完整' };
      seen.add(type);
      offset += size;
    }
    if (!seen.has('moov') && !seen.has('mdat')) return { ok: false, container, reason: '影片缺少媒體資料（moov/mdat）' };
    return { ok: true, container };
  } finally { fs.closeSync(fd); }
}

const VIDEO_EXT = /\.(mp4|mov|mkv|m4v|webm)$/i;
const SUBTITLE_EXT = /\.(srt|vtt|txt)$/i;

module.exports = { sniffImage, inspectVideoContainer, readHead, VIDEO_EXT, SUBTITLE_EXT };
