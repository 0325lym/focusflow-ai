'use strict';
/**
 * YouTube 上傳（FR-08、圖 7-4-9）。
 * mode=disabled：不上傳；mode=mock：本機模擬（不連外，播放仍用本機檔案，供開發展示）；
 * mode=live：以 OAuth refresh token 透過 YouTube Data API v3 resumable upload，以 unlisted 上傳。
 * 狀態：null → uploading → uploaded | failed（retrySafe 決定可否重試，預設上限 3 次）。
 */
const fs = require('node:fs');
const crypto = require('node:crypto');
const config = require('../config');
const { E } = require('../utils/errors');

function mode() {
  const m = config.youtube.mode;
  if (m === 'live' && !(config.youtube.clientId && config.youtube.clientSecret && config.youtube.refreshToken)) return 'misconfigured';
  return ['disabled', 'mock', 'live'].includes(m) ? m : 'disabled';
}
const enabled = () => ['mock', 'live'].includes(mode());

async function accessToken() {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.youtube.clientId,
      client_secret: config.youtube.clientSecret,
      refresh_token: config.youtube.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    const err = new Error(`OAuth 取得權杖失敗：${json.error || res.status}`);
    err.retrySafe = true;
    throw err;
  }
  return json.access_token;
}

/**
 * 上傳檔案。回傳 { youtubeVideoId, youtubeUrl, privacy }；
 * 失敗時拋出 err.retrySafe（true 代表影片內容尚未送出，可安全重試）。
 */
async function uploadFile({ filePath, title, description = '', privacy = 'unlisted' }) {
  const m = mode();
  if (m === 'disabled') { const e = new Error('YouTube 上傳未啟用'); e.retrySafe = true; throw e; }
  if (m === 'misconfigured') { const e = new Error('YouTube OAuth 憑證不完整'); e.retrySafe = true; throw e; }
  if (!filePath || !fs.existsSync(filePath)) { const e = new Error('本機影片檔不存在'); e.retrySafe = false; e.missingFile = true; throw e; }
  if (m === 'mock') {
    await new Promise((r) => setTimeout(r, config.youtube.mockDelayMs));
    const id = `mock-${crypto.randomBytes(6).toString('base64url').slice(0, 11)}`;
    return { youtubeVideoId: id, youtubeUrl: null, privacy, simulated: true };
  }
  const token = await accessToken();
  const size = fs.statSync(filePath).size;
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(size),
      'X-Upload-Content-Type': 'video/*',
    },
    body: JSON.stringify({
      snippet: { title: String(title).slice(0, 100), description: String(description).slice(0, 4900), categoryId: '27' },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: false },
    }),
  });
  if (!init.ok) {
    const txt = await init.text().catch(() => '');
    const e = new Error(`建立上傳工作失敗（HTTP ${init.status}）${txt.slice(0, 120)}`);
    e.retrySafe = true;
    throw e;
  }
  const sessionUrl = init.headers.get('location');
  if (!sessionUrl) { const e = new Error('YouTube 未回傳上傳位址'); e.retrySafe = true; throw e; }
  // 從此開始可能已送出影片內容：失敗即不可自動重試，需先人工確認頻道
  try {
    const put = await fetch(sessionUrl, {
      method: 'PUT',
      headers: { 'Content-Length': String(size), 'Content-Type': 'video/*' },
      body: fs.createReadStream(filePath),
      duplex: 'half',
    });
    const json = await put.json().catch(() => ({}));
    if (!put.ok || !json.id) throw new Error(`上傳失敗（HTTP ${put.status}）`);
    return { youtubeVideoId: json.id, youtubeUrl: `https://youtu.be/${json.id}`, privacy };
  } catch (err) {
    err.retrySafe = false;
    throw err;
  }
}

/** 將自有頻道的影片轉為私人（刪除影片、短影音退回時） */
async function setPrivacy(youtubeVideoId, privacy = 'private') {
  if (!youtubeVideoId) return { skipped: true };
  if (mode() !== 'live' || youtubeVideoId.startsWith('mock-')) return { simulated: true, privacy };
  try {
    const token = await accessToken();
    const res = await fetch('https://www.googleapis.com/youtube/v3/videos?part=status', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: youtubeVideoId, status: { privacyStatus: privacy } }),
    });
    return { ok: res.ok, privacy };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** 手動重試前的條件檢查（409 錯誤碼依序判斷） */
function assertRetryAllowed(yt) {
  if (!yt || !yt.status) {
    if (!enabled()) throw E.conflict('YOUTUBE_UPLOAD_DISABLED', 'YouTube 自動上傳未啟用');
    return;
  }
  if (yt.status === 'uploaded') throw E.conflict('YOUTUBE_UPLOAD_ALREADY_COMPLETED', '影片已上傳完成');
  if (yt.status !== 'failed') throw E.conflict('YOUTUBE_UPLOAD_RETRY_NOT_ALLOWED', '目前狀態不可重試上傳');
  if (!yt.retrySafe) throw E.conflict('YOUTUBE_UPLOAD_RETRY_UNSAFE', '上次失敗時可能已送出影片內容，請先到 YouTube Studio 確認是否已有重複影片');
  if ((yt.attemptCount || 0) >= config.youtube.maxAttempts) throw E.conflict('YOUTUBE_UPLOAD_RETRY_LIMIT_REACHED', '已達重試次數上限');
  if (!enabled()) throw E.conflict('YOUTUBE_UPLOAD_DISABLED', 'YouTube 自動上傳未啟用');
}

module.exports = { mode, enabled, uploadFile, setPrivacy, assertRetryAllowed };
