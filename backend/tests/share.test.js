'use strict';
/** 用通道公開本機完整版：沒有存取碼什麼都看不到；有存取碼也碰不到管理員、開發工具與內部 API */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, DEMO } = require('./helpers');

const CODE = 'abcd-efgh-jkmn';
const VISITOR_CODE = 'pqrs-tuvw-xyz2';
let s;
let gate;
let base;
let cookie;

test.before(async () => {
  s = await startServer();
  const { createShareProxy } = require('../src/utils/shareProxy');
  gate = createShareProxy({ target: s.origin, code: CODE, visitorCode: VISITOR_CODE });
  await new Promise((r) => gate.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${gate.address().port}`;
  const r = await fetch(`${base}/login?role=teacher&code=${CODE}`, { redirect: 'manual' });
  cookie = (r.headers.get('set-cookie') || '').split(';')[0];
});
test.after(async () => {
  gate?.closeAllConnections();
  await new Promise((r) => (gate ? gate.close(r) : r()));
  await s?.close();
});

const via = (path, { method = 'GET', token, body, headers = {} } = {}) => fetch(base + path, {
  method, redirect: 'manual',
  headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
  body: body ? JSON.stringify(body) : undefined,
});
const loginVia = async ([email, password, role, portal]) => {
  const r = await via('/api/v1/auth/login', { method: 'POST', body: { email, password, role, portal } });
  return { status: r.status, json: await r.json() };
};

test('沒有存取碼：網頁、API、影片、上傳檔都看不到', async () => {
  for (const p of ['/', '/login', '/api/v1/meta', '/health', '/demo-media/ai-1.mp4', '/uploads/videos/x.mp4', '/assets/x.js']) {
    const r = await fetch(base + p, { redirect: 'manual' });
    assert.equal(r.status, 401, p);
  }
  const page = await (await fetch(`${base}/`, { headers: { Accept: 'text/html' } })).text();
  assert.match(page, /存取碼/);
  assert.equal((await fetch(`${base}/?code=wrong`, { redirect: 'manual' })).status, 401);
  assert.equal((await fetch(`${base}/api/v1/meta`, { headers: { Cookie: 'ff_share=guess' } })).status, 401);
});

test('存取碼正確：寫入 cookie 並轉回原本的頁面，網址不留存取碼，也不會被導到外部網站', async () => {
  const r = await fetch(`${base}/login?role=teacher&code=${CODE}`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/login?role=teacher');
  const c = r.headers.get('set-cookie');
  assert.match(c, /HttpOnly/i);
  assert.match(c, /Secure/i);
  assert.match(c, /SameSite=Lax/i);
  assert.ok(!c.includes(CODE), 'cookie 不直接存存取碼');

  const form = await fetch(`${base}/__share`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `code=${CODE.toUpperCase()}` });
  assert.equal(form.status, 302, '手動輸入時不分大小寫');

  for (const p of [`/.//evil.example/?code=${CODE}`, `//evil.example/?code=${CODE}`, `/%5Cevil.example/?code=${CODE}`]) {
    const loc = (await new Promise((resolve, reject) => {
      require('node:http').get({ host: '127.0.0.1', port: gate.address().port, path: p }, resolve).on('error', reject);
    })).headers.location;
    assert.match(loc, /^\/(?![/\\])/, `${p} → ${loc}`);
  }
});

test('有存取碼：學生和老師可以登入使用，影片可以分段播放', async () => {
  const student = await loginVia(DEMO.student);
  assert.equal(student.status, 200);
  const courses = await via('/api/v1/courses', { token: student.json.data.token });
  assert.equal(courses.status, 200);
  assert.equal((await loginVia(DEMO.teacher)).status, 200);
  const video = await via('/demo-media/ai-1.mp4', { headers: { Range: 'bytes=0-99' } });
  assert.equal(video.status, 206);
  assert.equal((await video.arrayBuffer()).byteLength, 100);
});

test('有存取碼也不能用管理員：不能登入，拿本機的管理員 token 也不行', async () => {
  const r = await loginVia(DEMO.admin);
  assert.equal(r.status, 403);
  assert.equal(r.json.error.code, 'ADMIN_LOCAL_ONLY');
  const token = await s.login(...DEMO.admin);
  assert.equal((await s.req('GET', '/courses', { token })).status, 200, '本機不受影響');
  for (const p of ['/api/v1/admin/eval/runs', '/api/v1/courses', '/api/v1/auth/me', '/api/v1/ADMIN/line/check']) {
    assert.ok([403, 404].includes((await via(p, { token })).status), p);
  }
});

test('有存取碼也碰不到開發工具、內部 API 與 LINE Webhook；前端也不顯示開發工具', async () => {
  const student = (await loginVia(DEMO.student)).json.data.token;
  for (const [method, p] of [['GET', '/api/v1/dev/mail'], ['GET', '/api/v1/DEV/mail'], ['GET', '/api/v1/%64ev/mail'], ['GET', '/api/v1//dev/mail'], ['GET', '/api/v1/dev//mail'], ['GET', '/api/v1/dev/mail/'], ['POST', '/api/v1/dev/line/send'], ['POST', '/api/v1/line/webhook'], ['POST', '/api/v1/internal/videos/x/segments']]) {
    const r = await via(p, { method, token: student, ...(method === 'POST' ? { body: {} } : {}), headers: { 'X-Processing-Secret': 'focusflow-dev-processing-secret' } });
    assert.equal(r.status, 404, `${method} ${p}`);
  }
  // 開頭多一個斜線時不會進到 API，只會拿到網站首頁
  const home = await via('//api/v1/dev/mail', { token: student });
  assert.match(home.headers.get('content-type') || '', /text\/(html|plain)/);
  // 對照：同一個內部 API 從本機打得到（密鑰錯誤回 401），證明上面的 404 是公開模式擋下的
  const local = await fetch(`${s.origin}/api/v1/internal/videos/x/segments`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Processing-Secret': 'wrong' }, body: '{}' });
  assert.equal(local.status, 401);
  const meta = (await (await via('/api/v1/meta', { headers: { 'X-FocusFlow-Public': '0' } })).json()).data;
  assert.equal(meta.features.devTools, false, '訪客不能用標頭關掉限制');
  assert.equal(meta.features.demoAccounts, true);
  assert.ok(meta.limits.maxVideoMb <= 95, 'Cloudflare 單次上傳上限 100 MB');
  assert.equal((await s.req('GET', '/meta')).data.features.devTools, true, '本機仍可使用開發工具');
});

test('投影 QR code 用的訪客存取碼：可以免註冊體驗，但不能登入密碼公開的示範帳號', async () => {
  const r = await fetch(`${base}/?code=${VISITOR_CODE}`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  const visitorCookie = r.headers.get('set-cookie').split(';')[0];
  assert.notEqual(visitorCookie, cookie);
  const call = (path, options = {}) => via(path, { ...options, headers: { Cookie: visitorCookie, ...options.headers } });

  const { features } = (await (await call('/api/v1/meta')).json()).data;
  assert.equal(features.guestLogin, true);
  assert.equal(features.demoAccounts, false);
  assert.equal(features.devTools, false);

  // 連續試很多次也不能把示範帳號鎖住，否則展示者自己會登入不了；自己帶標頭也沒用
  for (let i = 0; i < 6; i += 1) {
    for (const [email, password, role] of [DEMO.teacher, DEMO.student]) {
      const login = await call('/api/v1/auth/login', { method: 'POST', body: { email, password: i ? 'wrong-password' : password, role }, headers: { 'X-FocusFlow-Public': '1' } });
      assert.equal(login.status, 403);
      assert.equal((await login.json()).error.code, 'DEMO_ACCOUNT_LOCAL_ONLY');
    }
  }
  assert.equal((await loginVia(DEMO.teacher)).status, 200, '一般分享連結仍可用示範教師');

  const guest = (await (await call('/api/v1/auth/guest', { method: 'POST', body: {} })).json()).data;
  assert.equal((await call(`/api/v1/courses/${guest.courseId}`, { token: guest.token })).status, 200);
  assert.equal((await call('/api/v1/dev/mail')).status, 404);
});

test('訪客不能用寫在公開程式碼裡的密鑰，偽造成老師登入', async () => {
  const jwt = require('jsonwebtoken');
  const { getDb } = require('../src/db');
  const teacher = getDb().users.findOne((u) => u.email === DEMO.teacher[0]);
  const jar = (await fetch(`${base}/?code=${VISITOR_CODE}`, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  for (const secret of ['focusflow-dev-jwt-secret-change-me', 'change-me-to-a-long-random-string']) {
    const forged = jwt.sign({ sub: teacher._id, role: 'teacher', tv: teacher.tokenVersion || 0 }, secret);
    const r = await fetch(`${base}/api/v1/courses`, { headers: { Cookie: jar, Authorization: `Bearer ${forged}` } });
    assert.equal(r.status, 401, '偽造的登入被接受了');
  }
});

test('產生的存取碼夠長且每次不同', () => {
  const { newShareCode } = require('../src/utils/shareProxy');
  const a = newShareCode();
  assert.match(a, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  assert.notEqual(a, newShareCode());
});

test('啟動它的終端機被強制結束時，大門也會自己關掉（不會留在背景繼續對外）', async () => {
  const { spawn } = require('node:child_process');
  const path = require('node:path');
  const script = path.join(__dirname, '../src/scripts/share.js');
  // 模擬 npm：中間隔一層 shell 再啟動 share.js（Node 只會自動清掉直接啟動的子程序），然後強制結束最上層
  const parent = spawn(process.execPath, ['-e', `
    const c = require('node:child_process').spawn(${JSON.stringify(`"${process.execPath}" "${script}" --local`)}, { shell: true, stdio: ['ignore', 'pipe', 'ignore'] });
    c.stdout.on('data', (d) => process.stdout.write(d));
    setInterval(() => {}, 1000);
  `], { env: { ...process.env, PORT: new URL(s.origin).port }, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  parent.stdout.on('data', (d) => { out += d; });
  const until = async (fn, ms) => { for (let i = 0; i < ms / 100; i += 1) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
  try {
    assert.ok(await until(() => /localhost:\d+/.test(out), 15000), `大門沒有啟動：${out}`);
    const url = out.match(/http:\/\/localhost:\d+/)[0];
    assert.equal((await fetch(url)).status, 401);
    parent.kill('SIGKILL');
    const closed = await until(() => fetch(url).then(() => false, () => true), 8000);
    assert.ok(closed, '啟動它的程序結束後，大門仍然開著');
  } finally {
    parent.kill('SIGKILL');
    const left = out.match(/pid (\d+)/); // 測試失敗時不留下背景程序
    if (left) { try { process.kill(Number(left[1]), 'SIGKILL'); } catch { /* 已經結束 */ } }
  }
});

test('等通道生效：連續多次都正常才算數；通道接通前不查 DNS，免得「查無此網址」被會場的 DNS 記住', async () => {
  const { waitUntilReachable } = require('../src/utils/cloudflared');
  const ok = [401, 401]; const down = [530, 530]; const mixed = [401, 530];
  let calls;
  const run = (rounds, answers) => {
    calls = [];
    const next = (list) => { const v = list.length > 1 ? list.shift() : list[0]; if (v instanceof Error) throw v; return v; };
    return waitUntilReachable('https://a-b-c.trycloudflare.com', {
      wait: async () => {},
      edgeStatuses: async (host) => { calls.push(`edge:${host}`); return next(rounds); },
      hasPublicDns: async (host) => { calls.push(`dns:${host}`); return next(answers); },
    });
  };

  // 剛接通時會時好時壞：中間只要有一次不正常就重新計算
  assert.equal(await run([new Error('連線失敗'), down, ok, mixed, ok, ok, down, ok], [false, true]), 'ready');
  assert.equal(calls.filter((c) => c === 'edge:a-b-c.trycloudflare.com').length, 12, '最後要連續 5 次正常');
  assert.equal(calls.findIndex((c) => c.startsWith('dns:')), 12, '通道穩定之後才查 DNS');

  assert.equal(await run([mixed], [true]), 'down');
  assert.ok(!calls.some((c) => c.startsWith('dns:')), '通道沒接通就不查 DNS');
  assert.equal(await run([ok], [new Error('被防火牆擋住')]), 'unsure', '查不到公共 DNS 時回報不確定，不會一直等');
});

test('Cloudflare 限制次數時，用看得懂的話說明，不丟一堆英文訊息', () => {
  const { explainFailure } = require('../src/utils/cloudflared');
  const limited = explainFailure('cloudflared 結束（代碼 1）', ['INF Requesting new quick Tunnel on trycloudflare.com...', 'quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed']);
  assert.match(limited, /短時間內開太多次/);
  assert.doesNotMatch(limited, /provisioning/);
  const other = explainFailure('cloudflared 結束（代碼 1）', ['ERR something else']);
  assert.match(other, /代碼 1/);
  assert.match(other, /something else/);
});
