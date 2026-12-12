'use strict';
/** Cloudflare 臨時通道（quick tunnel）：不需要帳號，每次啟動網址都不同，程式關掉通道就消失 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');

/** 從 cloudflared 的輸出找出臨時通道網址 */
function parseTunnelUrl(line) {
  const m = String(line || '').match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/i);
  return m ? m[0] : null;
}

function findCloudflared() {
  const candidates = [
    process.env.CLOUDFLARED_PATH,
    'C:/Program Files (x86)/cloudflared/cloudflared.exe',
    'C:/Program Files/cloudflared/cloudflared.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft/WinGet/Links/cloudflared.exe'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || 'cloudflared';
}

/** @returns {Promise<{ url: string, stop: () => void, closed: Promise<number|null> }>} */
async function openTunnel(localUrl, { timeoutMs = 40000 } = {}) {
  const named = ['config.yml', 'config.yaml'].map((f) => path.join(os.homedir(), '.cloudflared', f)).find((p) => fs.existsSync(p));
  if (named) console.warn(`⚠ 找到 ${named}：有這個設定檔時臨時通道可能無法使用，失敗的話請先暫時改名。`);
  const cf = spawn(findCloudflared(), ['tunnel', '--no-autoupdate', '--url', localUrl], { stdio: ['ignore', 'pipe', 'pipe'] });
  process.once('exit', () => cf.kill()); // 不論怎麼結束，都不留下通道
  const recent = [];
  const closed = new Promise((resolve) => { cf.on('exit', (code) => resolve(code)); });
  const url = await new Promise((resolve, reject) => {
    const fail = (msg) => { cf.kill(); reject(new Error(`${msg}${recent.length ? `\ncloudflared 最後的訊息：\n${recent.join('\n')}` : ''}`)); };
    const timer = setTimeout(() => fail(`${timeoutMs / 1000} 秒內沒有拿到通道網址，請檢查網路後再試`), timeoutMs);
    cf.on('error', (err) => { clearTimeout(timer); reject(new Error(`無法執行 cloudflared（${err.message}）。安裝方式：winget install --id Cloudflare.cloudflared`)); });
    closed.then((code) => { clearTimeout(timer); fail(`cloudflared 結束（代碼 ${code}）`); });
    for (const stream of [cf.stdout, cf.stderr]) {
      readline.createInterface({ input: stream }).on('line', (line) => {
        recent.push(line); if (recent.length > 5) recent.shift();
        const found = parseTunnelUrl(line);
        if (found) { clearTimeout(timer); resolve(found); }
      });
    }
  });
  return { url, stop: () => cf.kill(), closed };
}

/** 本機後端有沒有在執行 */
async function assertBackendRunning(backend) {
  try {
    const r = await fetch(`${backend}/health`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error(String(r.status));
  } catch {
    throw new Error(`找不到本機後端（${backend}）。請先在另一個終端機的 backend 資料夾執行 npm start。`);
  }
}

module.exports = { openTunnel, parseTunnelUrl, assertBackendRunning };
