'use strict';
/**
 * 把這台電腦上的完整版（含 Gemini）暫時公開給別人用：
 *   1. 在本機開一個要輸入存取碼的「大門」（utils/shareProxy.js）
 *   2. 用 Cloudflare 臨時通道把大門公開成 https 網址
 * 用法：先在另一個終端機 npm start，再執行 npm run share；按 Ctrl+C 結束，網址立刻失效。
 *       npm run share -- --local   只在本機開大門、不對外，用來先看訪客會看到什麼
 * 想要伺服器和通道一起啟動，用 npm run demo（scripts/demo.js）。
 */
const config = require('../config');
const { createShareProxy, newShareCode } = require('../utils/shareProxy');
const { openTunnel, waitUntilReachable, assertBackendRunning } = require('../utils/cloudflared');
const { onShutdown } = require('../utils/lifecycle');

const localSite = `http://localhost:${config.port}`;

/**
 * 開大門和通道，回傳要告訴展示者的連結。每次呼叫都是新的網址和存取碼。
 * local：只開大門、不對外
 * @returns {Promise<{ link: string, qrPage: string, text: string, stop: () => void, closed: Promise }>}
 */
async function openShare({ local = false } = {}) {
  const code = newShareCode();
  const visitorCode = newShareCode();
  const gate = createShareProxy({ target: `http://127.0.0.1:${config.port}`, code, visitorCode });
  await new Promise((r) => gate.listen(0, '127.0.0.1', r));
  const closeGate = () => { gate.closeAllConnections(); gate.close(); };
  const describe = (url) => {
    const link = `${url}/?code=${code}`;
    return { link, qrPage: `${localSite}/qr#${encodeURIComponent(`${url}/?code=${visitorCode}`)}` };
  };

  if (local) {
    const d = describe(`http://localhost:${gate.address().port}`);
    return { ...d, stop: closeGate, closed: new Promise(() => {}), text: `只在本機預覽（沒有對外公開）：${d.link}` };
  }

  let tunnel;
  try {
    tunnel = await openTunnel(`http://127.0.0.1:${gate.address().port}`);
  } catch (err) { closeGate(); throw err; }
  console.log('通道已建立，等待接通（通常 10～40 秒）……');
  const state = await waitUntilReachable(tunnel.url);
  if (state === 'down') {
    tunnel.stop();
    closeGate();
    throw new Error('通道建立了，但一直沒有接通。');
  }
  const d = describe(tunnel.url);
  return {
    ...d,
    stop: () => { tunnel.stop(); closeGate(); },
    closed: tunnel.closed.then(closeGate),
    text: `${state === 'ready' ? '已公開，現在就能開啟。' : '通道已接通，但無法確認外面查不查得到網址，請先用手機試開。'}

  給老師或教授的連結（已含存取碼，可以登入示範學生和示範教師，不要投影出來）：
  ${d.link}

  或分開給：網址 ${tunnel.url}　存取碼 ${code}

  投影用 QR code（在這台電腦開啟；掃描的人可以免註冊體驗，但不能登入示範帳號）：
  ${d.qrPage}

管理員、LINE 模擬器和開發信箱只能在這台電腦的 ${localSite} 使用。`,
  };
}

async function main() {
  await assertBackendRunning(`http://127.0.0.1:${config.port}`);
  const local = process.argv.includes('--local');
  let share = null;
  let stopping = false;
  onShutdown(() => { stopping = true; share?.stop(); process.exit(0); });
  if (!local) console.log('正在建立 Cloudflare 通道……');
  share = await openShare({ local });
  console.log(local ? `${share.text}\n按 Ctrl+C 結束（pid ${process.pid}）。`
    : `\n${share.text}\n請保持這個視窗和 npm start 的視窗開著，電腦不要進入睡眠。按 Ctrl+C 結束，網址立刻失效。`);
  await share.closed;
  if (stopping) return;
  console.error('\n通道中斷了，網址已失效。請重新執行 npm run share（會換新的網址和存取碼）。');
  process.exit(1);
}

module.exports = { openShare };

if (require.main === module) main().catch((err) => { console.error(err.message || err); process.exit(1); });
