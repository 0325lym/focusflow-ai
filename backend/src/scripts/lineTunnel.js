'use strict';
/**
 * demo 當天讓手機上的 LINE 連到本機的 FocusFlow：
 *   1. 在本機開一個只轉送 LINE Webhook 的 proxy（網站、登入 API 都不對外）
 *   2. 用 Cloudflare 臨時通道（cloudflared quick tunnel）把這個 proxy 公開成 https 網址
 *   3. 有設定 LINE_CHANNEL_ACCESS_TOKEN 時，自動把網址設成 LINE 的 Webhook 並送一次測試
 * 用法：先在另一個終端機 npm start，再執行 npm run line:tunnel；按 Ctrl+C 結束（通道隨之關閉）。
 * 臨時通道每次啟動網址都不同，所以每次都要重新設定 Webhook（本程式會自動做）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const config = require('../config');
const lineApi = require('../services/lineApi.service');
const { createWebhookProxy, parseTunnelUrl } = require('../utils/webhookProxy');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findCloudflared() {
  const candidates = [
    process.env.CLOUDFLARED_PATH,
    'C:/Program Files (x86)/cloudflared/cloudflared.exe',
    'C:/Program Files/cloudflared/cloudflared.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft/WinGet/Links/cloudflared.exe'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || 'cloudflared';
}

async function main() {
  const backend = `http://127.0.0.1:${config.port}`;
  try {
    const r = await fetch(`${backend}/health`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error(String(r.status));
  } catch {
    console.error(`找不到本機後端（${backend}）。請先在另一個終端機的 backend 資料夾執行 npm start。`);
    process.exit(1);
  }

  const proxy = createWebhookProxy({ target: backend, path: lineApi.WEBHOOK_PATH });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;
  console.log(`只轉送 ${lineApi.WEBHOOK_PATH} 的 proxy：${proxyUrl}`);

  const exe = findCloudflared();
  const cf = spawn(exe, ['tunnel', '--no-autoupdate', '--url', proxyUrl], { stdio: ['ignore', 'pipe', 'pipe'] });
  cf.on('error', (err) => {
    console.error(`無法執行 cloudflared（${err.message}）。安裝方式：winget install --id Cloudflare.cloudflared`);
    process.exit(1);
  });
  const stop = () => { cf.kill(); proxy.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('30 秒內沒有拿到通道網址')), 30000);
    for (const stream of [cf.stdout, cf.stderr]) {
      readline.createInterface({ input: stream }).on('line', (line) => {
        const found = parseTunnelUrl(line);
        if (found) { clearTimeout(timer); resolve(found); }
      });
    }
    cf.on('exit', (code) => reject(new Error(`cloudflared 結束（代碼 ${code}）`)));
  });
  const webhook = `${url}${lineApi.WEBHOOK_PATH}`;
  console.log(`\nLINE Webhook 網址：${webhook}\n`);

  if (!lineApi.isLive()) {
    console.log('尚未設定 LINE_CHANNEL_ACCESS_TOKEN（目前是模擬器模式），請手動把上面的網址貼到 LINE Developers 的 Webhook URL。');
  } else {
    // 臨時通道剛建立時 DNS 可能還沒生效，LINE 的測試失敗就稍等再試
    let result = null;
    for (let i = 1; i <= 6; i += 1) {
      try {
        result = await lineApi.setWebhook(webhook);
        if (result.test?.success) break;
      } catch (err) {
        result = { test: { success: false, reason: err.message } };
      }
      console.log(`LINE 測試第 ${i} 次未成功（${result.test?.reason || result.test?.detail || '未知原因'}），稍後重試…`);
      await sleep(5000);
    }
    if (result?.test?.success) console.log('已設定 LINE Webhook，LINE 的連線測試成功。現在可以用手機傳訊息給 Bot。');
    else console.log('LINE 的連線測試仍未成功，請到管理後台「使用統計」頁的「LINE 連線」區塊檢查設定。');
    const status = await lineApi.check();
    for (const p of status.problems) console.log(`⚠ ${p}`);
  }
  console.log('\n保持這個視窗開著；按 Ctrl+C 會關閉通道。');
}

main().catch((err) => { console.error(err.message || err); process.exit(1); });
