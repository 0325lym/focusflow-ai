'use strict';
/** Cloudflare 臨時通道（quick tunnel）：不需要帳號，每次啟動網址都不同，程式關掉通道就消失 */
const dns = require('node:dns');
const fs = require('node:fs');
const https = require('node:https');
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

function explainFailure(reason, lines) {
  if (lines.some((l) => /status 429/.test(l))) return 'Cloudflare 暫時不讓這個網路再開新通道（短時間內開太多次），通常等一兩分鐘就會恢復。';
  return `${reason}${lines.length ? `\ncloudflared 最後的訊息：\n${lines.join('\n')}` : ''}`;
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
    const fail = (msg) => { cf.kill(); reject(new Error(explainFailure(msg, recent))); };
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 直接連 Cloudflare 的每個入口各問兩次通道通了沒；只查一定存在的 trycloudflare.com，不查通道自己的網址 */
async function edgeStatuses(host) {
  const ips = await dns.promises.resolve4('trycloudflare.com');
  const ask = (ip) => new Promise((resolve) => {
    const req = https.request({ host: ip, servername: host, headers: { Host: host }, path: '/', timeout: 8000, agent: false }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('timeout', () => req.destroy(new Error('逾時')));
    req.on('error', () => resolve(0));
    req.end();
  });
  return Promise.all([...ips, ...ips].map(ask));
}

/** 用 DNS over HTTPS 查公共 DNS，不經過這台電腦和會場的 DNS */
async function hasPublicDns(host) {
  const r = await fetch(`https://1.1.1.1/dns-query?name=${host}&type=A`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(6000) });
  return ((await r.json()).Answer || []).some((a) => a.type === 1);
}

const STABLE_ROUNDS = 5;

/**
 * 等到外面的人連得到通道（大門回 401）。實測新通道要 10～40 秒才接通，剛接通的幾秒時好時壞，所以要連續多次正常才算數。
 * 臨時網址剛建立時還查不到，這時去查，「查無此網址」會被沿路的 DNS 記住約一分鐘；
 * 展示電腦和觀眾用同一個 Wi-Fi 時，觀眾也會跟著打不開。所以通道穩定之後才查，而且只查公共 DNS。
 * @returns {Promise<'ready'|'unsure'|'down'>} unsure：通道正常，但查不到公共 DNS（可能被防火牆擋住）；down：通道一直沒接通
 */
async function waitUntilReachable(url, deps = {}) {
  const d = { edgeStatuses, hasPublicDns, wait: sleep, ...deps };
  const host = new URL(url).hostname;
  let stable = 0;
  for (let i = 0; i < 100 && stable < STABLE_ROUNDS; i += 1) {
    await d.wait(1000);
    const statuses = await d.edgeStatuses(host).catch(() => [0]);
    stable = statuses.every((s) => s === 401) ? stable + 1 : 0;
  }
  if (stable < STABLE_ROUNDS) return 'down';
  for (let i = 0; i < 6; i += 1) {
    if (await d.hasPublicDns(host).catch(() => false)) return 'ready';
    await d.wait(5000);
  }
  return 'unsure';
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

module.exports = { openTunnel, parseTunnelUrl, explainFailure, waitUntilReachable, assertBackendRunning };
