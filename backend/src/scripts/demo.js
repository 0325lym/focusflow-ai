'use strict';
/**
 * 一鍵啟動完整版並對外公開（npm run demo，或點兩下 start-demo.cmd／桌面捷徑）：
 *   1. 伺服器還沒執行就在這個程式裡啟動；已經在執行就直接使用
 *   2. 開通道，並用預設瀏覽器打開投影用的 QR code
 * 通道開不起來或中途斷線時會自動重試，本機版照常使用（會場沒有網路時仍然可以自己展示）。
 * 按 Ctrl+C 或關掉視窗，伺服器和通道一起結束。
 *   --local    不對外公開　　--no-open  不自動打開瀏覽器
 */
const { spawn } = require('node:child_process');
const config = require('../config');
const { onShutdown } = require('../utils/lifecycle');
const { openShare } = require('./share');

const RETRY_MS = 20000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const site = `http://localhost:${config.port}`;
const BACKUP_QR = 'https://0325lym.github.io/focusflow-ai/qr'; // 不需要這台電腦的展示版

/** 'running'：FocusFlow 已在執行；'free'：沒有程式；'other'：被其他程式占用 */
async function probe() {
  try {
    const r = await fetch(`http://127.0.0.1:${config.port}/health`, { signal: AbortSignal.timeout(3000) });
    const json = await r.json().catch(() => null);
    return json?.data?.status === 'ok' && json.data.qa ? 'running' : 'other';
  } catch (err) {
    return err.cause?.code === 'ECONNREFUSED' ? 'free' : 'other';
  }
}

async function ensureServer() {
  const state = await probe();
  if (state === 'other') throw new Error(`連接埠 ${config.port} 被其他程式占用，請先關掉那個程式再試。`);
  if (state === 'running') { console.log(`伺服器已經在執行，直接使用：${site}`); return; }
  console.log('正在啟動伺服器……');
  require('../server');
  for (let i = 0; i < 60; i += 1) {
    if (await probe() === 'running') return;
    await sleep(500);
  }
  throw new Error('伺服器沒有成功啟動，請看上面的訊息。');
}

function openBrowser(url) {
  if (process.argv.includes('--no-open')) return;
  const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => console.log(`請自行開啟：${url}`)).unref();
}

async function main() {
  const local = process.argv.includes('--local');
  let share = null;
  onShutdown(() => { share?.stop(); process.exit(0); });
  await ensureServer();

  for (;;) {
    try {
      if (!local) console.log('正在建立 Cloudflare 通道……');
      share = await openShare({ local });
      console.log(`\n${share.text}\n\n請保持這個視窗開著，電腦不要進入睡眠。關掉視窗或按 Ctrl+C，網址立刻失效。`);
      openBrowser(local ? site : share.qrPage);
      await share.closed;
      console.log('\n通道中斷了，原本的網址和 QR code 已失效。');
    } catch (err) {
      console.log(`\n通道開不起來：${err.message}`);
    }
    share = null;
    console.log(`本機版不受影響，可以繼續使用 ${site}。${RETRY_MS / 1000} 秒後自動重試，成功時會打開新的 QR code。\n等不及的話，先投影展示版的 QR code：${BACKUP_QR}`);
    await sleep(RETRY_MS);
  }
}

main().catch((err) => { console.error(err.message || err); process.exit(1); });
