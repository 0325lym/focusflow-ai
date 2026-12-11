'use strict';
/** 安全標頭、錯誤處理、Processing Secret 與 LINE 簽章驗證 */
const crypto = require('node:crypto');
const config = require('../config');
const { AppError, E } = require('../utils/errors');

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (req.path.startsWith('/api/')) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
}

function notFoundApi(req, _res, next) {
  next(E.notFound('ROUTE_NOT_FOUND', `找不到 API：${req.method} ${req.path}`));
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  let e = err;
  if (err && err.type === 'entity.parse.failed') e = E.badRequest('INVALID_JSON', '請求內容不是有效的 JSON');
  if (err && err.type === 'entity.too.large') e = E.badRequest('PAYLOAD_TOO_LARGE', '請求內容過大');
  // 靜態檔案（express.static）找不到檔案或範圍不合法時帶的是 4xx 狀態碼，不是伺服器錯誤
  const st = err && (err.status || err.statusCode);
  if (!(e instanceof AppError) && Number.isInteger(st) && st >= 400 && st < 500) {
    e = new AppError(st, st === 404 ? 'NOT_FOUND' : 'REQUEST_ERROR', st === 404 ? '找不到檔案' : '請求無法處理');
  }
  if (!(e instanceof AppError)) {
    console.error('[error]', req.method, req.originalUrl, err);
    e = new AppError(500, 'INTERNAL_ERROR', '系統發生錯誤，請稍後再試');
  }
  res.status(e.status).json({ success: false, error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } });
}

/** Pipeline 回報 webhook：以共享密鑰驗證（不使用 JWT） */
function requireProcessingSecret(req, _res, next) {
  const given = String(req.headers['x-processing-secret'] || '');
  const expected = config.processingSecret;
  const a = Buffer.from(given); const b = Buffer.from(expected);
  if (!given || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return next(E.unauthorized('PROCESSING_SECRET_INVALID', '處理回報驗證失敗'));
  }
  return next();
}

/** LINE Webhook：以 Channel Secret 對原始 body 做 HMAC-SHA256，比對 X-Line-Signature */
function verifyLineSignature(req, _res, next) {
  const sig = String(req.headers['x-line-signature'] || '');
  const raw = req.rawBody;
  if (!sig || !raw) return next(E.unauthorized('LINE_SIGNATURE_MISSING', '缺少 LINE 簽章'));
  const expected = crypto.createHmac('sha256', config.line.channelSecret).update(raw).digest('base64');
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return next(E.unauthorized('LINE_SIGNATURE_INVALID', 'LINE 簽章不符'));
  return next();
}

function signLineBody(raw) {
  return crypto.createHmac('sha256', config.line.channelSecret).update(raw).digest('base64');
}

module.exports = { securityHeaders, notFoundApi, errorHandler, requireProcessingSecret, verifyLineSignature, signLineBody };
