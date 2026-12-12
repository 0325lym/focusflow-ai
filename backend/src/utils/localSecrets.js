'use strict';
/**
 * 沒有設定密鑰時，自動產生隨機值並存在資料夾裡（DATA_DIR/.secrets.json，不會進 git）。
 * 程式碼是公開的：固定的預設值等於沒有密鑰，用通道對外公開時，任何人都能偽造成老師登入。
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PLACEHOLDER = /^(change-me|focusflow-dev-)/; // .env.example 與舊版的預設文字，視為沒有設定
const usable = (v) => typeof v === 'string' && v.length >= 32;

/** @returns {Record<string, string>} 依 names 的順序回傳每個密鑰：有設定就用設定的，否則用這台電腦自己的 */
function resolveSecrets(names, dataDir, env = process.env) {
  const result = {};
  const missing = [];
  for (const n of names) {
    if (env[n] && !PLACEHOLDER.test(env[n])) result[n] = env[n]; else missing.push(n);
  }
  if (!missing.length) return result;

  const file = path.join(dataDir, '.secrets.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* 還沒有檔案，或檔案損壞：重新產生 */ }
  const created = missing.filter((n) => !usable(saved[n]));
  for (const n of created) saved[n] = crypto.randomBytes(32).toString('hex');
  if (created.length) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(saved, null, 2), { mode: 0o600 });
    } catch (err) {
      console.warn(`[config] 無法儲存自動產生的密鑰（${err.message}），重新啟動後需要重新登入`);
    }
  }
  for (const n of missing) result[n] = saved[n];
  return result;
}

module.exports = { resolveSecrets };
