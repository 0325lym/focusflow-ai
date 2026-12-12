'use strict';
/**
 * 公開模式：請求是經由 npm run share 的大門進來的（標頭由 utils/shareProxy.js 加上，訪客無法拿掉）。
 * 示範帳號的密碼是公開的，所以公開模式下不開放管理員（見 auth.middleware、auth.service），
 * 也不開放看得到驗證信的開發工具、內部 API 與 LINE Webhook。
 * 直接開 localhost 不帶這個標頭，不受任何影響。
 *
 * localOnly 要直接掛在路由上，不要改成比對網址開頭：/api/v1//dev 這類寫法會繞過比對。
 */
const { E } = require('../utils/errors');

function publicMode(req, _res, next) {
  const mode = req.headers['x-focusflow-public'];
  req.isPublic = mode === '1' || mode === 'visitor';
  req.isVisitor = mode === 'visitor'; // 掃投影 QR code 進來的：也不能登入密碼公開的示範帳號
  next();
}

const localOnly = (req, _res, next) => next(req.isPublic ? E.notFound('ROUTE_NOT_FOUND', '找不到 API') : undefined);

module.exports = { publicMode, localOnly };
