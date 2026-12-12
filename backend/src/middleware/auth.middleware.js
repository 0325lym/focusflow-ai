'use strict';
/**
 * authenticate()：驗證 Bearer JWT，並重新查詢使用者（停用、刪除或 token 版本變更即失效）。
 * requireRole()：角色授權；所有權限判斷由後端執行，不依賴前端畫面（NFR-01）。
 */
const jwt = require('jsonwebtoken');
const config = require('../config');
const { getDb } = require('../db');
const { E } = require('../utils/errors');

function extractToken(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  return null;
}

function authenticate(req, _res, next) {
  const token = extractToken(req);
  if (!token) return next(E.unauthorized('TOKEN_MISSING', '請先登入'));
  let payload;
  try {
    payload = jwt.verify(token, config.jwt.secret);
  } catch (err) {
    return next(E.unauthorized(err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID', '登入已失效，請重新登入'));
  }
  const user = getDb().users.findById(payload.sub);
  if (!user) return next(E.unauthorized('TOKEN_INVALID', '登入已失效，請重新登入'));
  if (!user.isActive) return next(E.forbidden('ACCOUNT_DISABLED', '此帳號已停用'));
  if ((user.tokenVersion || 0) !== (payload.tv || 0)) return next(E.unauthorized('TOKEN_REVOKED', '登入已失效，請重新登入'));
  if (user.role !== payload.role) return next(E.unauthorized('TOKEN_ROLE_CHANGED', '帳號身分已變更，請重新登入'));
  if (req.isPublic && user.role === 'admin') return next(E.forbidden('ADMIN_LOCAL_ONLY', '管理員功能只能在展示者的電腦上使用'));
  req.user = user;
  return next();
}

const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user) return next(E.unauthorized());
  if (!roles.includes(req.user.role)) return next(E.forbidden('ROLE_FORBIDDEN', '此功能不開放給目前身分'));
  return next();
};

module.exports = { authenticate, requireRole, extractToken };
