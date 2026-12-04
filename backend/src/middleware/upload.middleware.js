'use strict';
/**
 * 上傳中介層（Multer）：
 * - 課程影片與短影音成品：寫入磁碟，單檔 500 MB、每批 10 支（另可附字幕檔）
 * - 頭像：記憶體，1 MiB
 * - 問題回報截圖：記憶體，最多 3 張、每張 10 MiB
 * - CSV 名單：記憶體，1 MiB
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const config = require('../config');
const { E } = require('../utils/errors');

const dirs = {
  videos: path.join(config.uploadDir, 'videos'),
  transcripts: path.join(config.uploadDir, 'transcripts'),
  shorts: path.join(config.uploadDir, 'shorts'),
  tmp: path.join(config.uploadDir, 'tmp'),
  feedback: path.join(config.dataDir, 'feedback'),
};
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

// multer 以 latin1 解析檔名，轉回 UTF-8 以支援中文檔名（已是 UTF-8 的字串不再處理）
const NON_LATIN1 = new RegExp('[^\\u0000-\\u00ff]');
const REPLACEMENT_CHAR = String.fromCharCode(0xfffd);
function fixName(name) {
  if (typeof name !== 'string' || NON_LATIN1.test(name)) return name;
  try {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    return decoded.includes(REPLACEMENT_CHAR) ? name : decoded;
  } catch { return name; }
}

const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, dirs.tmp),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6);
    cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
  },
});

const videoUpload = multer({
  storage: diskStorage,
  limits: { fileSize: config.upload.maxVideoMb * 1024 * 1024, files: config.upload.maxBatch * 2 + 2, fields: 50 },
});

const memory = (maxBytes, files) => multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxBytes, files },
});

const avatarUpload = memory(config.upload.avatarMaxBytes, 1);
const feedbackUpload = memory(config.upload.feedbackMaxBytes, config.upload.feedbackMaxFiles);
const csvUpload = memory(1024 * 1024, 1);

function eachFile(req, fn) {
  if (req.file) fn(req.file);
  if (Array.isArray(req.files)) req.files.forEach(fn);
  else if (req.files) for (const arr of Object.values(req.files)) arr.forEach(fn);
}

/** 將 multer 錯誤轉為統一錯誤碼 */
function wrap(mw, { tooLargeMsg = '檔案過大', tooManyMsg = '檔案數量超過上限' } = {}) {
  return (req, res, next) => {
    mw(req, res, (err) => {
      eachFile(req, (f) => { f.originalname = fixName(f.originalname); });
      if (!err) return next();
      cleanupFiles(req);
      if (err.code === 'LIMIT_FILE_SIZE') return next(E.badRequest('FILE_TOO_LARGE', tooLargeMsg));
      if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') return next(E.badRequest('TOO_MANY_FILES', tooManyMsg));
      return next(E.badRequest('UPLOAD_FAILED', `上傳失敗：${err.message}`));
    });
  };
}

function cleanupFiles(req) {
  eachFile(req, (f) => { if (f.path) fs.promises.unlink(f.path).catch(() => {}); });
}

module.exports = { dirs, videoUpload, avatarUpload, feedbackUpload, csvUpload, wrap, cleanupFiles, fixName };
