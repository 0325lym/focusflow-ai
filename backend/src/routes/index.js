'use strict';
/** 匯集各模組 router 並掛載於 /api/v1；短影音腳本 router 排在影片 router 之前 */
const express = require('express');

const api = express.Router();
api.use(require('./auth.routes'));
api.use(require('./course.routes'));
api.use(require('./shorts.routes'));
api.use(require('./video.routes'));
api.use(require('./qa.routes'));
api.use(require('./line.routes'));
api.use(require('./misc.routes'));
api.use(require('./admin.routes'));
api.use(require('./dev.routes'));

module.exports = api;
