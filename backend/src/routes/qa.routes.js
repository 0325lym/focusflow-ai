'use strict';
/** 網頁多輪對話（conversation.routes）與單輪提問（qa.routes） */
const express = require('express');
const { ah, ok } = require('../utils/errors');
const { authenticate } = require('../middleware/auth.middleware');
const conversation = require('../services/conversation.service');
const qa = require('../services/qa.service');

const r = express.Router();

r.get('/conversations', authenticate, ah(async (req, res) => ok(res, conversation.list(req.user, String(req.query.courseId || '')))));
r.post('/conversations', authenticate, ah(async (req, res) => ok(res, conversation.create(req.user, (req.body || {}).courseId), 201)));
r.get('/conversations/:conversationId/messages', authenticate, ah(async (req, res) => ok(res, conversation.messages(req.user, req.params.conversationId))));
r.post('/conversations/:conversationId/messages', authenticate, ah(async (req, res) => ok(res, await conversation.send(req.user, req.params.conversationId, (req.body || {}).content), 201)));
r.post('/conversations/:conversationId/messages/:messageId/retry', authenticate, ah(async (req, res) => ok(res, await conversation.retry(req.user, req.params.conversationId, req.params.messageId))));

// 單輪提問端點：保留為 API 介面（網頁畫面改走對話路由）
r.post('/qa/ask', authenticate, ah(async (req, res) => {
  const { courseId, question } = req.body || {};
  const result = await qa.ask(req.user, { courseId, question, channel: 'web' });
  ok(res, { ...result, sources: qa.presentSources(result.sources) });
}));
r.get('/qa/quota', authenticate, ah(async (req, res) => ok(res, qa.quotaInfo(req.user))));
r.get('/qa/recent', authenticate, ah(async (req, res) => ok(res, qa.myRecentQuestions(req.user, { limit: Number(req.query.limit) || 10 }))));

module.exports = r;
