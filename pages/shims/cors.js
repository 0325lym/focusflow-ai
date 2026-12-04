'use strict';
// 瀏覽器展示版的 API 與網頁同源，不需要 CORS 標頭
module.exports = () => (_req, _res, next) => next();
