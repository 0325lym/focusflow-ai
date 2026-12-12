'use strict';
/**
 * 把這台電腦上的完整版（含 Gemini）暫時公開給別人用：
 *   1. 在本機開一個要輸入存取碼的「大門」（utils/shareProxy.js）
 *   2. 用 Cloudflare 臨時通道把大門公開成 https 網址
 * 用法：先在另一個終端機 npm start，再執行 npm run share；按 Ctrl+C 結束，網址立刻失效。
 *       npm run share -- --local   只在本機開大門、不對外，用來先看訪客會看到什麼
 */
const config = require('../config');
const { createShareProxy, newShareCode } = require('../utils/shareProxy');
const { openTunnel, assertBackendRunning } = require('../utils/cloudflared');
const { onShutdown } = require('../utils/lifecycle');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 臨時通道剛建立時 DNS 要幾秒才生效；大門回 401 就代表外面連得到了 */
async function waitUntilReachable(url) {
  for (let i = 0; i < 12; i += 1) {
    await sleep(4000);
    try {
      const r = await fetch(`${url}/`, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
      if (r.status === 401) return true;
    } catch { /* 還沒生效 */ }
  }
  return false;
}

async function main() {
  const backend = `http://127.0.0.1:${config.port}`;
  await assertBackendRunning(backend);
  const code = newShareCode();
  const visitorCode = newShareCode();
  const gate = createShareProxy({ target: backend, code, visitorCode });
  await new Promise((r) => gate.listen(0, '127.0.0.1', r));
  let tunnel = null;
  let stopping = false;
  onShutdown(() => { stopping = true; tunnel?.stop(); process.exit(0); });
  const local = `http://localhost:${gate.address().port}`;

  if (process.argv.includes('--local')) {
    console.log(`只在本機預覽（沒有對外公開）：${local}/?code=${code}\n按 Ctrl+C 結束（pid ${process.pid}）。`);
    return;
  }

  console.log('正在建立 Cloudflare 通道……');
  tunnel = await openTunnel(`http://127.0.0.1:${gate.address().port}`);
  tunnel.closed.then(() => {
    if (stopping) return;
    console.error('\n通道中斷了，網址已失效。請重新執行 npm run share（會換新的網址和存取碼）。');
    process.exit(1);
  });

  const ready = await waitUntilReachable(tunnel.url);
  console.log(`
${ready ? '已公開，現在就能開啟。' : '通道已建立，但這台電腦還連不到它（DNS 可能還沒更新），請過一兩分鐘用手機試開。'}

  給老師或教授的連結（已含存取碼，可以登入示範學生和示範教師，不要投影出來）：
  ${tunnel.url}/?code=${code}

  或分開給：網址 ${tunnel.url}　存取碼 ${code}

  投影用 QR code（在這台電腦開啟；掃描的人可以免註冊體驗，但不能登入示範帳號）：
  http://localhost:${config.port}/qr#${encodeURIComponent(`${tunnel.url}/?code=${visitorCode}`)}

管理員、LINE 模擬器和開發信箱只能在這台電腦的 ${backend.replace('127.0.0.1', 'localhost')} 使用。
請保持這個視窗和 npm start 的視窗開著，電腦不要進入睡眠。按 Ctrl+C 結束，網址立刻失效。`);
}

main().catch((err) => { console.error(err.message || err); process.exit(1); });
