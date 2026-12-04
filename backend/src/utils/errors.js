'use strict';
/** 統一錯誤格式：{ success:false, error:{ code, message, details } } */
class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const E = {
  badRequest: (code, msg, details) => new AppError(400, code, msg, details),
  unauthorized: (code = 'UNAUTHORIZED', msg = '請先登入') => new AppError(401, code, msg),
  forbidden: (code = 'FORBIDDEN', msg = '沒有權限執行此操作') => new AppError(403, code, msg),
  notFound: (code = 'NOT_FOUND', msg = '找不到資源') => new AppError(404, code, msg),
  conflict: (code, msg, details) => new AppError(409, code, msg, details),
  unprocessable: (code, msg, details) => new AppError(422, code, msg, details),
  tooMany: (code, msg, details) => new AppError(429, code, msg, details),
  unavailable: (code, msg, details) => new AppError(503, code, msg, details),
};

/** 包裝 async route handler，錯誤統一交給 error middleware */
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });

module.exports = { AppError, E, ah, ok };
