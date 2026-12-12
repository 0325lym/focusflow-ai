'use strict';
/** 沒有設定登入密鑰時自動產生：程式碼是公開的，不能有固定的預設值 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const load = (dir, env = {}) => {
  const base = { ...process.env, DATA_DIR: dir, FOCUSFLOW_SKIP_ENV_FILE: '1' };
  delete base.JWT_SECRET; delete base.PROCESSING_SECRET;
  const code = "const c = require('./src/config'); console.log(JSON.stringify([c.jwt.secret, c.processingSecret]))";
  return JSON.parse(execFileSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), env: { ...base, ...env }, encoding: 'utf8' }));
};
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focusflow-secret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('沒有設定時產生隨機密鑰：每台電腦不同，重新啟動後不變（登入不會失效）', (t) => {
  const dir = tmp(t);
  const first = load(dir);
  assert.ok(first[0].length >= 32 && first[1].length >= 32);
  assert.notEqual(first[0], first[1]);
  assert.deepEqual(load(dir), first);
  assert.notEqual(load(tmp(t))[0], first[0]);
});

test('有設定就用設定的；範例檔裡的預設文字視為沒有設定', (t) => {
  const dir = tmp(t);
  assert.deepEqual(load(dir, { JWT_SECRET: 'my-own-secret', PROCESSING_SECRET: 'my-own-other' }), ['my-own-secret', 'my-own-other']);
  const example = load(dir, { JWT_SECRET: 'change-me-to-a-long-random-string', PROCESSING_SECRET: 'change-me-too' });
  assert.ok(example.every((s) => !s.startsWith('change-me')));
  assert.deepEqual(example, load(dir));
});

test('密鑰檔損壞時重新產生，不會用空的密鑰', (t) => {
  const dir = tmp(t);
  load(dir);
  fs.writeFileSync(path.join(dir, '.secrets.json'), '{"JWT_SECRET":""');
  const again = load(dir);
  assert.ok(again[0].length >= 32);
  assert.deepEqual(load(dir), again);
});
