'use strict';
/** 一鍵啟動（npm run demo、桌面捷徑）：伺服器＋通道一起開、一起關；通道失敗不影響本機版 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const SCRIPT = path.join(__dirname, '../src/scripts/demo.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { for (let i = 0; i < ms / 100; i += 1) { if (await fn()) return true; await sleep(100); } return false; };
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const isUp = (port) => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false);

async function launch(args, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focusflow-demo-'));
  const port = env.PORT || await freePort();
  const proc = spawn(process.execPath, ['--no-warnings', SCRIPT, '--no-open', ...args], {
    env: { ...process.env, NODE_ENV: 'test', DATA_DIR: dir, PORT: String(port), FOCUSFLOW_SKIP_ENV_FILE: '1', FOCUSFLOW_NO_AUTO_SEED: '1', GEMINI_API_KEY: '', LINE_CHANNEL_ACCESS_TOKEN: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const run = { port, proc, out: '', code: undefined };
  for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => { run.out += d; });
  proc.on('exit', (code) => { run.code = code; });
  run.stop = async () => {
    proc.kill('SIGKILL');
    await until(() => run.code !== undefined || proc.signalCode, 5000);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 檔案鎖定時略過 */ }
  };
  return run;
}

test('一次啟動伺服器和大門，結束時兩個都關掉', async () => {
  const run = await launch(['--local']);
  try {
    assert.ok(await until(() => /\?code=/.test(run.out)), run.out);
    assert.ok(await isUp(run.port));
    const gate = run.out.match(/http:\/\/localhost:(\d+)\/\?code=/);
    assert.equal((await fetch(`http://127.0.0.1:${gate[1]}/`)).status, 401);
    run.proc.kill('SIGKILL');
    assert.ok(await until(async () => !(await isUp(run.port)), 5000), '伺服器還在執行');
    assert.ok(await until(() => fetch(`http://127.0.0.1:${gate[1]}/`).then(() => false, () => true), 5000), '大門還在執行');
  } finally { await run.stop(); }
});

test('伺服器已經在執行時直接使用，不重複啟動', async () => {
  const first = await launch(['--local']);
  let second;
  try {
    assert.ok(await until(() => /\?code=/.test(first.out)), first.out);
    second = await launch(['--local'], { PORT: String(first.port) });
    assert.ok(await until(() => /\?code=/.test(second.out)), second.out);
    assert.match(second.out, /伺服器已經在執行/);
    await second.stop();
    assert.ok(await isUp(first.port), '關掉第二個不影響原本的伺服器');
  } finally { await second?.stop(); await first.stop(); }
});

test('通道開不起來（例如會場沒有網路）：說明原因，本機版照常使用', async () => {
  const run = await launch([], { CLOUDFLARED_PATH: process.execPath }); // node 不認得 tunnel 參數，會立刻結束
  try {
    assert.ok(await until(() => /本機版不受影響/.test(run.out)), run.out);
    await sleep(500);
    assert.equal(run.code, undefined, `程式不應該結束：${run.out}`);
    assert.ok(await isUp(run.port));
  } finally { await run.stop(); }
});

test('連接埠被其他程式占用：說明原因並結束，不把別的程式公開出去', async () => {
  const other = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  const run = await launch(['--local'], { PORT: String(other.address().port) });
  try {
    assert.ok(await until(() => run.code !== undefined, 10000), run.out);
    assert.equal(run.code, 1);
    assert.match(run.out, /被其他程式占用/);
    assert.doesNotMatch(run.out, /\?code=/);
  } finally { await run.stop(); other.close(); }
});
