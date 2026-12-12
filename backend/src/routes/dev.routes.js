'use strict';
/**
 * 開發工具（DEV_TOOLS_ENABLED，正式環境預設關閉）：
 * - LINE 模擬器：以 Channel Secret 簽章後，真的打到本機 /api/v1/line/webhook（走完整驗簽流程），再讀取 outbox 回覆
 * - 開發信箱：未設定 SMTP 時的寄信紀錄（忘記密碼驗證碼）
 */
const crypto = require('node:crypto');
const express = require('express');
const config = require('../config');
const { getDb } = require('../db');
const { ah, ok, E } = require('../utils/errors');
const { signLineBody } = require('../middleware/common.middleware');

const { localOnly } = require('../middleware/publicMode.middleware');

const r = express.Router();
r.use('/dev', localOnly, (_req, _res, next) => (config.features.devTools ? next() : next(E.notFound('ROUTE_NOT_FOUND', '找不到 API'))));

async function postWebhook(event) {
  const body = JSON.stringify({ destination: 'Udev', events: [event] });
  const port = process.env.FOCUSFLOW_ACTUAL_PORT || config.port;
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/line/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Line-Signature': signLineBody(body) },
    body,
  });
  if (!res.ok) throw E.badRequest('LINE_WEBHOOK_REJECTED', `Webhook 回應 ${res.status}`);
}

r.post('/dev/line/send', ah(async (req, res) => {
  const { lineUserId, text, postbackData, type } = req.body || {};
  if (!/^U[a-zA-Z0-9_-]{3,40}$/.test(String(lineUserId || ''))) throw E.badRequest('LINE_USER_ID_INVALID', 'LINE 使用者 ID 須以 U 開頭');
  const base = { replyToken: crypto.randomBytes(16).toString('hex'), source: { type: 'user', userId: lineUserId }, timestamp: Date.now(), mode: 'active', webhookEventId: crypto.randomUUID() };
  let event;
  if (type === 'follow') event = { ...base, type: 'follow' };
  else if (postbackData) event = { ...base, type: 'postback', postback: { data: String(postbackData) } };
  else {
    if (!String(text || '').trim()) throw E.badRequest('LINE_TEXT_REQUIRED', '請輸入訊息');
    event = { ...base, type: 'message', message: { id: String(Date.now()), type: 'text', text: String(text) } };
  }
  await postWebhook(event);
  ok(res, { replyToken: event.replyToken });
}));

r.get('/dev/line/outbox', ah(async (req, res) => {
  const { lineUserId, replyToken } = req.query;
  const items = getDb().lineOutbox.find((m) => (!lineUserId || m.lineUserId === lineUserId) && (!replyToken || m.replyToken === replyToken), { sort: { createdAt: 1 } });
  ok(res, items.slice(-100));
}));

r.get('/dev/line/users', ah(async (_req, res) => {
  ok(res, getDb().users.find((u) => !!u.lineUserId).map((u) => ({ name: u.name, email: u.email, lineUserId: u.lineUserId })));
}));

r.delete('/dev/line/outbox', ah(async (req, res) => {
  const { lineUserId } = req.query;
  ok(res, { deleted: getDb().lineOutbox.deleteMany((m) => !lineUserId || m.lineUserId === lineUserId) });
}));

r.get('/dev/mail', ah(async (_req, res) => ok(res, getDb().mailOutbox.find(null, { sort: { createdAt: -1 }, limit: 50 }))));
r.delete('/dev/mail', ah(async (_req, res) => { getDb().mailOutbox.clear(); ok(res, { cleared: true }); }));

module.exports = r;
