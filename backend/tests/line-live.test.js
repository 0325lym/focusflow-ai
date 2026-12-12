'use strict';
/** 真的 LINE Bot：連線檢查、設定 Webhook、只開放 Webhook 的轉送 proxy（用假的 LINE API 測，不連外） */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { startServer, DEMO } = require('./helpers');

let s;
let fake;
let calls = [];
let config; // startServer() 之後才能載入，否則會用到真的資料庫與 .env
const saved = {};

/** 假的 LINE Messaging API：記錄收到的呼叫，回傳官方文件格式的結果 */
function startFakeLine() {
  return new Promise((resolve) => {
    let endpoint = 'https://old.example.com/api/v1/line/webhook';
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
        const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
        if (req.headers.authorization !== 'Bearer test-token') return send(401, { message: 'Authentication failed' });
        if (req.method === 'GET' && req.url === '/v2/bot/info') return send(200, { userId: 'Ubot', basicId: '@123abcd', displayName: 'FocusFlow 測試', chatMode: 'bot' });
        if (req.method === 'GET' && req.url === '/v2/bot/channel/webhook/endpoint') return send(200, { endpoint, active: true });
        if (req.method === 'PUT' && req.url === '/v2/bot/channel/webhook/endpoint') { endpoint = JSON.parse(body).endpoint; return send(200, {}); }
        if (req.method === 'POST' && req.url === '/v2/bot/channel/webhook/test') return send(200, { success: true, timestamp: '2026-12-11T00:00:00Z', statusCode: 200, reason: 'OK', detail: '200' });
        if (req.method === 'POST' && req.url === '/v2/bot/chat/loading/start') return send(202, {});
        if (req.method === 'POST' && req.url === '/v2/bot/message/reply') return send(200, {});
        return send(404, { message: 'Not found' });
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

test.before(async () => {
  s = await startServer();
  config = require('../src/config');
  fake = await startFakeLine();
  Object.assign(saved, { apiBase: config.line.apiBase, accessToken: config.line.accessToken, channelSecret: config.line.channelSecret });
});
test.after(async () => {
  Object.assign(config.line, saved);
  await new Promise((r) => fake.close(r));
  await s?.close();
});
test.beforeEach(() => { calls = []; });

test('LINE 連線檢查：沒有 token 時為模擬器模式，不呼叫 LINE', async () => {
  config.line.accessToken = '';
  const token = await s.login(...DEMO.admin);
  const r = await s.req('GET', '/admin/line/check', { token });
  assert.equal(r.status, 200);
  assert.equal(r.data.mode, 'simulator');
  assert.equal(calls.length, 0);
});

test('LINE 連線檢查：有 token 時讀取 Bot 資訊與 Webhook，並指出設定問題', async () => {
  config.line.apiBase = `http://127.0.0.1:${fake.address().port}`;
  config.line.accessToken = 'test-token';
  config.line.channelSecret = 'focusflow-dev-line-secret';
  const token = await s.login(...DEMO.admin);
  const r = await s.req('GET', '/admin/line/check', { token });
  assert.equal(r.data.mode, 'live');
  assert.equal(r.data.bot.displayName, 'FocusFlow 測試');
  assert.equal(r.data.bot.basicId, '@123abcd');
  assert.equal(r.data.webhook.endpoint, 'https://old.example.com/api/v1/line/webhook');
  assert.ok(r.data.problems.some((p) => p.includes('LINE_CHANNEL_SECRET')), '密鑰還是預設值要提醒');

  config.line.channelSecret = 'real-secret';
  const ok = await s.req('GET', '/admin/line/check', { token });
  assert.ok(!ok.data.problems.some((p) => p.includes('LINE_CHANNEL_SECRET')));

  config.line.accessToken = 'wrong-token';
  const bad = await s.req('GET', '/admin/line/check', { token });
  assert.equal(bad.data.ok, false);
  assert.ok(bad.data.problems.some((p) => p.includes('401')), 'token 錯誤要顯示 LINE 回應的狀態碼');
});

test('設定 Webhook：只接受 https 的 …/api/v1/line/webhook 網址，設定後呼叫 LINE 的測試', async () => {
  config.line.apiBase = `http://127.0.0.1:${fake.address().port}`;
  config.line.accessToken = 'test-token';
  const token = await s.login(...DEMO.admin);
  const rejected = await s.req('POST', '/admin/line/webhook', { token, body: { endpoint: 'http://abc.trycloudflare.com/api/v1/line/webhook' } });
  assert.equal(rejected.status, 400);
  assert.equal(calls.length, 0);

  const url = 'https://abc-def.trycloudflare.com/api/v1/line/webhook';
  const r = await s.req('POST', '/admin/line/webhook', { token, body: { endpoint: url } });
  assert.equal(r.status, 200);
  assert.equal(r.data.endpoint, url);
  assert.equal(r.data.test.success, true);
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), ['PUT /v2/bot/channel/webhook/endpoint', 'POST /v2/bot/channel/webhook/test']);
  assert.deepEqual(calls[0].body, { endpoint: url });

  const student = await s.login(...DEMO.student);
  assert.equal((await s.req('POST', '/admin/line/webhook', { token: student, body: { endpoint: url } })).status, 403);
});

test('Webhook 轉送 proxy：只放行 LINE Webhook 路徑，其餘一律 404；轉送後簽章仍有效', async () => {
  const { createWebhookProxy } = require('../src/utils/webhookProxy');
  const { parseTunnelUrl } = require('../src/utils/cloudflared');
  config.line.channelSecret = 'focusflow-dev-line-secret';
  const proxy = createWebhookProxy({ target: s.origin, path: '/api/v1/line/webhook' });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${proxy.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/v1/auth/login`, { method: 'POST' })).status, 404, '登入 API 不可經由通道存取');
    assert.equal((await fetch(`${base}/`)).status, 404, '網站本身不可經由通道存取');
    assert.equal((await fetch(`${base}/api/v1/line/webhook/../../auth/login`, { method: 'POST' })).status, 404);

    const body = JSON.stringify({ destination: 'U', events: [] });
    const sig = crypto.createHmac('sha256', config.line.channelSecret).update(body).digest('base64');
    const good = await fetch(`${base}/api/v1/line/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Line-Signature': sig }, body });
    assert.equal(good.status, 200);
    const forged = await fetch(`${base}/api/v1/line/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Line-Signature': 'bad' }, body });
    assert.equal(forged.status, 401, '簽章錯誤仍由後端拒絕');
  } finally {
    await new Promise((r) => proxy.close(r));
  }

  assert.equal(parseTunnelUrl('2026-12-11T00:00:00Z INF |  https://quiet-river-1234.trycloudflare.com  |'), 'https://quiet-river-1234.trycloudflare.com');
  assert.equal(parseTunnelUrl('ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": timeout'), null, '錯誤訊息裡的 API 網址不是通道網址');
  assert.equal(parseTunnelUrl('INF Requesting new quick Tunnel on trycloudflare.com...'), null);
});

test('輸入中動畫：真的 LINE Bot 才送，模擬器模式不連外', async () => {
  const lineApi = require('../src/services/lineApi.service');
  config.line.apiBase = `http://127.0.0.1:${fake.address().port}`;
  config.line.accessToken = '';
  await lineApi.startLoading('Ustudent');
  assert.equal(calls.length, 0);
  config.line.accessToken = 'test-token';
  await lineApi.startLoading('Ustudent');
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.body]), [['POST', '/v2/bot/chat/loading/start', { chatId: 'Ustudent', loadingSeconds: 20 }]]);
});
