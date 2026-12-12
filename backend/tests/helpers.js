'use strict';
/**
 * 測試輔助：每個測試檔（node --test 以獨立子程序執行）使用自己的暫存資料夾與資料庫，
 * 關閉所有外部服務（Gemini / LINE / SMTP / YouTube 皆走本機模擬），並在隨機埠啟動 API。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function setupEnv(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focusflow-test-'));
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATA_DIR: dir,
    FOCUSFLOW_SKIP_ENV_FILE: '1',
    FOCUSFLOW_NO_AUTO_SEED: '1',
    GEMINI_API_KEY: '',
    LINE_CHANNEL_ACCESS_TOKEN: '',
    SMTP_HOST: '',
    DEV_TOOLS_ENABLED: 'true',
    DEV_MAIL_OUTBOX: 'true',
    YOUTUBE_UPLOAD_MODE: 'mock',
    YOUTUBE_MOCK_DELAY_MS: '20',
    PIPELINE_STAGE_DELAY_MS: '0',
    ...extra,
  });
  return dir;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 最小可通過容器檢查的 MP4（ftyp + moov + mdat） */
function fakeMp4(fill = 0) {
  const box = (type, payload) => {
    const b = Buffer.alloc(8 + payload.length);
    b.writeUInt32BE(8 + payload.length, 0);
    b.write(type, 4, 'ascii');
    payload.copy(b, 8);
    return b;
  };
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\x02\0isomiso2mp41', 'binary')),
    box('moov', Buffer.alloc(32, fill)),
    box('mdat', Buffer.alloc(256, fill)),
  ]);
}

async function startServer({ seed = true, env = {} } = {}) {
  // config 在載入時就決定資料庫位置與金鑰：太早載入會用到真的 backend/data 和 .env
  if (require.cache[require.resolve('../src/config')]) {
    throw new Error('請在 startServer() 之後才 require src/ 底下的模組，否則測試會寫進真的資料庫');
  }
  const dir = setupEnv(env);
  const { getDb } = require('../src/db');
  const { createApp } = require('../src/app');
  if (seed) await require('../src/scripts/seedDemo').ensureBaseline({ log: () => {} });
  const app = createApp();
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = server.address().port;
  process.env.FOCUSFLOW_ACTUAL_PORT = String(port);
  const origin = `http://127.0.0.1:${port}`;
  const base = `${origin}/api/v1`;

  async function req(method, p, { token, body, form, headers = {}, rawBody } = {}) {
    const h = { ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    let payload;
    if (form) payload = form;
    else if (rawBody !== undefined) { payload = rawBody; h['Content-Type'] = h['Content-Type'] || 'application/json'; }
    else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    const res = await fetch(base + p, { method, headers: h, body: payload });
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data, error: json?.error };
  }

  async function login(email, password, role, portal) {
    const r = await req('POST', '/auth/login', { body: { email, password, role, portal } });
    if (r.status !== 200) throw new Error(`login ${email} failed: ${JSON.stringify(r.error)}`);
    return r.data.token;
  }

  async function waitFor(fn, { timeout = 15000, interval = 150 } = {}) {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      last = await fn();
      if (last) return last;
      await sleep(interval);
    }
    throw new Error('waitFor timeout');
  }

  async function close() {
    try { require('../src/services/videoProcessing.service').pause(true); } catch { /* ignore */ }
    await sleep(300); // 讓背景的模擬上傳／通知計時器跑完，再關閉資料庫
    await new Promise((r) => server.close(r));
    server.closeAllConnections?.();
    try { getDb().store.close(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 檔案鎖定時略過 */ }
  }

  return { origin, base, req, login, waitFor, close, getDb, dir };
}

const DEMO = {
  admin: ['admin@focusflow.local', 'Admin1234', 'admin', 'admin'],
  teacher: ['teacher@focusflow.local', 'Teacher1234', 'teacher'],
  teacher2: ['teacher2@focusflow.local', 'Teacher1234', 'teacher'],
  student: ['student@focusflow.local', 'Student1234', 'student'],
  student2: ['student2@focusflow.local', 'Student1234', 'student'],
  student3: ['student3@focusflow.local', 'Student1234', 'student'],
};

module.exports = { setupEnv, startServer, fakeMp4, sleep, DEMO };
