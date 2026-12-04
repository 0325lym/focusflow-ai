/**
 * API 用戶端：統一回應格式 { success, data } / { success:false, error:{ code, message, details } }
 * Token 存在 localStorage；任何帶 token 的請求回 401 時通知 AuthContext 清除登入狀態。
 */
// 網站可能部署在子路徑（GitHub Pages：/focusflow-ai/），API 跟著網站路徑走
const BASE = `${import.meta.env.BASE_URL}api/v1`;
const TOKEN_KEY = 'focusflow.token';

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details || null;
  }
}

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

let unauthorizedHandler = null;
export function onUnauthorized(fn) { unauthorizedHandler = fn; }

function handleFailure(status, json, hadToken) {
  const err = json?.error || {};
  const e = new ApiError(status, err.code || `HTTP_${status}`, err.message || `伺服器發生錯誤（${status}），請稍後再試`, err.details);
  // 401（token 失效）或帳號遭停用時，清除登入狀態回到登入頁
  const signedOut = status === 401 || (status === 403 && e.code === 'ACCOUNT_DISABLED');
  if (signedOut && hadToken && unauthorizedHandler) unauthorizedHandler(e);
  return e;
}

export async function api(path, { method = 'GET', body, form, signal } = {}) {
  const token = getToken();
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined && !form) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(BASE + path, { method, headers, body: form || (body !== undefined ? JSON.stringify(body) : undefined), signal });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK_ERROR', '無法連線到伺服器，請確認網路連線後再試');
  }
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON 回應 */ }
  if (!res.ok || !json || json.success === false) throw handleFailure(res.status, json, !!token);
  return json.data;
}

export const get = (p, opts) => api(p, opts);
export const post = (p, body) => api(p, { method: 'POST', body: body ?? {} });
export const patch = (p, body) => api(p, { method: 'PATCH', body: body ?? {} });
export const del = (p) => api(p, { method: 'DELETE' });
export const postForm = (p, form) => api(p, { method: 'POST', form });

/** 帶上傳進度的表單上傳（XHR）。回傳 { promise, abort } */
export function uploadWithProgress(path, form, onProgress) {
  const xhr = new XMLHttpRequest();
  const promise = new Promise((resolve, reject) => {
    xhr.open('POST', BASE + path);
    const token = getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      let json = null;
      try { json = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300 && json?.success) resolve(json.data);
      else reject(handleFailure(xhr.status, json, !!token));
    };
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR', '上傳中斷，請確認網路連線後重試'));
    xhr.onabort = () => reject(new ApiError(0, 'UPLOAD_ABORTED', '已取消上傳'));
    xhr.send(form);
  });
  return { promise, abort: () => xhr.abort() };
}

/** 需要授權的二進位資源（頭像、回報截圖）轉成 object URL */
export async function fetchBlobUrl(path) {
  const token = getToken();
  const res = await fetch(BASE + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    let json = null;
    try { json = await res.json(); } catch { /* ignore */ }
    throw handleFailure(res.status, json, !!token);
  }
  return URL.createObjectURL(await res.blob());
}

export const qs = (obj) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj || {})) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};
