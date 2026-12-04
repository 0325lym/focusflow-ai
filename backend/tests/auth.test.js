'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, DEMO } = require('./helpers');

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

test('各角色可登入，回傳 token 與使用者資料', async () => {
  for (const key of ['admin', 'teacher', 'student']) {
    const [email, password, role, portal] = DEMO[key];
    const r = await s.req('POST', '/auth/login', { body: { email, password, role, portal } });
    assert.equal(r.status, 200, key);
    assert.ok(r.data.token);
    assert.equal(r.data.user.role, role);
    assert.equal(r.data.user.passwordHash, undefined, '不可外洩密碼雜湊');
  }
});

test('身分不符或管理員未走管理入口時拒絕登入', async () => {
  const r1 = await s.req('POST', '/auth/login', { body: { email: DEMO.teacher[0], password: DEMO.teacher[1], role: 'student' } });
  assert.notEqual(r1.status, 200);
  const r2 = await s.req('POST', '/auth/login', { body: { email: DEMO.admin[0], password: DEMO.admin[1], role: 'student' } });
  assert.notEqual(r2.status, 200);
});

test('未帶 token 或角色不符的請求被擋下', async () => {
  assert.equal((await s.req('GET', '/auth/me')).status, 401);
  const st = await s.login(...DEMO.student);
  assert.equal((await s.req('GET', '/admin/overview', { token: st })).status, 403);
  assert.equal((await s.req('GET', '/auth/me', { token: 'garbage' })).status, 401);
});

test('學生註冊：驗證 Email 與密碼長度、拒絕重複 Email', async () => {
  const bad = await s.req('POST', '/auth/register', { body: { name: '測試', email: 'bad', password: '12345678' } });
  assert.equal(bad.status, 400);
  const short = await s.req('POST', '/auth/register', { body: { name: '測試', email: 'new1@test.tw', password: '123' } });
  assert.equal(short.status, 400);
  const ok = await s.req('POST', '/auth/register', { body: { name: '新生', email: 'new1@test.tw', password: 'Passw0rd!' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.user.role, 'student');
  const dup = await s.req('POST', '/auth/register', { body: { name: '新生', email: 'NEW1@test.tw', password: 'Passw0rd!' } });
  assert.equal(dup.status, 409);
});

test('連續登入失敗 5 次後鎖定帳號', async () => {
  const [email, password, role] = DEMO.student3;
  for (let i = 0; i < 5; i += 1) await s.req('POST', '/auth/login', { body: { email, password: 'wrong-pass', role } });
  const r = await s.req('POST', '/auth/login', { body: { email, password, role } });
  assert.equal(r.status, 429);
});

test('變更密碼後舊 token 失效、回傳新 token', async () => {
  const reg = await s.req('POST', '/auth/register', { body: { name: '換密碼', email: 'pw@test.tw', password: 'OldPass123' } });
  const oldToken = reg.data.token;
  const r = await s.req('POST', '/auth/change-password', { token: oldToken, body: { currentPassword: 'OldPass123', newPassword: 'NewPass123' } });
  assert.equal(r.status, 200);
  assert.ok(r.data.token);
  assert.equal((await s.req('GET', '/auth/me', { token: oldToken })).status, 401);
  assert.equal((await s.req('GET', '/auth/me', { token: r.data.token })).status, 200);
});

test('忘記密碼：寄出驗證碼（開發信箱）→ 錯誤碼拒絕 → 正確碼重設 → 舊 token 失效', async () => {
  await s.req('POST', '/auth/register', { body: { name: '忘記', email: 'forgot@test.tw', password: 'OldPass123' } });
  const oldToken = await s.login('forgot@test.tw', 'OldPass123', 'student');
  await s.req('DELETE', '/dev/mail');
  const f = await s.req('POST', '/auth/forgot-password', { body: { email: 'forgot@test.tw' } });
  assert.equal(f.status, 200);
  const unknown = await s.req('POST', '/auth/forgot-password', { body: { email: 'nobody@test.tw' } });
  assert.equal(unknown.status, 200, '不洩漏 Email 是否存在');
  const mails = (await s.req('GET', '/dev/mail')).data;
  assert.equal(mails.length, 1);
  const code = mails[0].text.match(/\b(\d{6})\b/)[1];
  const wrong = await s.req('POST', '/auth/reset-password', { body: { email: 'forgot@test.tw', code: code === '000000' ? '111111' : '000000', newPassword: 'Reset12345' } });
  assert.equal(wrong.status, 400);
  const ok = await s.req('POST', '/auth/reset-password', { body: { email: 'forgot@test.tw', code, newPassword: 'Reset12345' } });
  assert.equal(ok.status, 200);
  assert.equal((await s.req('GET', '/auth/me', { token: oldToken })).status, 401);
  assert.ok(await s.login('forgot@test.tw', 'Reset12345', 'student'));
});

test('管理員停用帳號後立即無法使用', async () => {
  const at = await s.login(...DEMO.admin);
  const reg = await s.req('POST', '/auth/register', { body: { name: '將停用', email: 'off@test.tw', password: 'OffPass123' } });
  const userToken = reg.data.token;
  const p = await s.req('PATCH', `/admin/users/${reg.data.user._id}`, { token: at, body: { isActive: false } });
  assert.equal(p.status, 200);
  const me = await s.req('GET', '/auth/me', { token: userToken });
  assert.equal(me.status, 403);
  assert.equal(me.error.code, 'ACCOUNT_DISABLED');
  const login = await s.req('POST', '/auth/login', { body: { email: 'off@test.tw', password: 'OffPass123', role: 'student' } });
  assert.notEqual(login.status, 200);
});
