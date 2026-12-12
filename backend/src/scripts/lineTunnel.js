'use strict';
/**
 * demo 當天讓手機上的 LINE 連到本機的 FocusFlow：
 *   1. 在本機開一個只轉送 LINE Webhook 的 proxy（網站、登入 API 都不對外）
 *   2. 用 Cloudflare 臨時通道（cloudflared quick tunnel）把這個 proxy 公開成 https 網址
 *   3. 有設定 LINE_CHANNEL_ACCESS_TOKEN 時，自動把網址設成 LINE 的 Webhook 並送一次測試
 * 用法：先在另一個終端機 npm start，再執行 npm run line:tunnel；按 Ctrl+C 結束（通道隨之關閉）。
 * 臨時通道每次啟動網址都不同，所以每次都要重新設定 Webhook（本程式會自動做）。
 */
const config = require('../config');
const lineApi = require('../services/lineApi.service');
const { createWebhookProxy } = require('../utils/webhookProxy');
const { openTunnel, assertBackendRunning } = require('../utils/cloudflared');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const backend = `http://127.0.0.1:${config.port}`;
  await assertBackendRunning(backend);

  const proxy = createWebhookProxy({ target: backend, path: lineApi.WEBHOOK_PATH });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;
  console.log(`只轉送 ${lineApi.WEBHOOK_PATH} 的 proxy：${proxyUrl}`);

  const { url, stop: stopTunnel } = await openTunnel(proxyUrl);
  const stop = () => { stopTunnel(); proxy.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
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
