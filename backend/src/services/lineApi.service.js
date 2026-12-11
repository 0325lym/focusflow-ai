'use strict';
/**
 * LINE Messaging API（真的 LINE Bot 才會用到）：連線檢查、設定與測試 Webhook、輸入中動畫。
 * 沒有設定 LINE_CHANNEL_ACCESS_TOKEN 時一律不連外（模擬器模式）。
 */
const config = require('../config');
const { E } = require('../utils/errors');

const DEV_SECRET = 'focusflow-dev-line-secret';
const WEBHOOK_PATH = '/api/v1/line/webhook';

const isLive = () => Boolean(config.line.accessToken);

async function call(method, path, body) {
  const res = await fetch(`${config.line.apiBase}${path}`, {
    method,
    headers: { Authorization: `Bearer ${config.line.accessToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  const raw = await res.text();
  let json = null;
  try { json = raw ? JSON.parse(raw) : null; } catch { /* 非 JSON 回應 */ }
  if (!res.ok) {
    const err = new Error(`LINE API ${res.status}：${json?.message || raw.slice(0, 120) || res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return json || {};
}

/** 管理員的「LINE 連線檢查」：列出 Bot 資訊、目前的 Webhook 與需要處理的設定問題 */
async function check() {
  if (!isLive()) {
    return { mode: 'simulator', ok: true, problems: [], bot: null, webhook: null, webhookPath: WEBHOOK_PATH };
  }
  const problems = [];
  if (!config.line.channelSecret || config.line.channelSecret === DEV_SECRET) {
    problems.push('LINE_CHANNEL_SECRET 仍是預設值：LINE 送來的訊息會因為簽章不符被拒絕，請填入 Channel secret。');
  }
  let bot = null;
  let webhook = null;
  try {
    const b = await call('GET', '/v2/bot/info');
    bot = { displayName: b.displayName, basicId: b.basicId, pictureUrl: b.pictureUrl || null, chatMode: b.chatMode || null };
  } catch (err) {
    problems.push(`讀取 Bot 資訊失敗（${err.message}）：請確認 LINE_CHANNEL_ACCESS_TOKEN 是否正確、是否過期。`);
  }
  if (bot) {
    try {
      webhook = await call('GET', '/v2/bot/channel/webhook/endpoint');
    } catch (err) {
      problems.push(`讀取 Webhook 設定失敗（${err.message}）。`);
    }
    if (webhook && !webhook.active) problems.push('Webhook 尚未啟用：請到 LINE Developers 的 Messaging API 分頁開啟「Use webhook」。');
    if (webhook && webhook.endpoint && !webhook.endpoint.endsWith(WEBHOOK_PATH)) problems.push(`Webhook 網址應以 ${WEBHOOK_PATH} 結尾。`);
    if (bot.chatMode && bot.chatMode !== 'bot') problems.push('官方帳號目前是聊天模式：請在 LINE Official Account Manager 的回應設定改成 Bot 模式，並關閉自動回應訊息。');
    if (bot.basicId && config.line.basicId !== bot.basicId) problems.push(`LINE_BOT_BASIC_ID（${config.line.basicId}）和 Bot 實際的 ID（${bot.basicId}）不同，學生的加好友連結會錯。`);
  }
  return { mode: 'live', ok: problems.length === 0, bot, webhook, problems, webhookPath: WEBHOOK_PATH };
}

/** 設定 Webhook 網址並請 LINE 實際送一次測試 */
async function setWebhook(endpoint) {
  const url = String(endpoint || '').trim();
  if (!/^https:\/\/[^\s/?#]+\/api\/v1\/line\/webhook$/.test(url)) {
    throw E.badRequest('LINE_WEBHOOK_URL_INVALID', `Webhook 網址必須是 https:// 開頭、以 ${WEBHOOK_PATH} 結尾`);
  }
  if (!isLive()) throw E.badRequest('LINE_NOT_CONFIGURED', '尚未設定 LINE_CHANNEL_ACCESS_TOKEN，目前是模擬器模式');
  try {
    await call('PUT', '/v2/bot/channel/webhook/endpoint', { endpoint: url });
  } catch (err) {
    throw E.badRequest('LINE_WEBHOOK_SET_FAILED', `設定 Webhook 失敗：${err.message}`);
  }
  let test;
  try {
    test = await call('POST', '/v2/bot/channel/webhook/test', { endpoint: url });
  } catch (err) {
    test = { success: false, reason: err.message };
  }
  return { endpoint: url, test };
}

/** 回答需要幾秒時，讓使用者在 LINE 看到「輸入中」動畫（失敗不影響回答） */
async function startLoading(lineUserId, seconds = 20) {
  if (!isLive() || !lineUserId) return;
  try {
    await call('POST', '/v2/bot/chat/loading/start', { chatId: lineUserId, loadingSeconds: seconds });
  } catch (err) {
    console.warn('[line] 輸入中動畫失敗', err.message);
  }
}

module.exports = { check, setWebhook, startLoading, call, isLive, DEV_SECRET, WEBHOOK_PATH };
