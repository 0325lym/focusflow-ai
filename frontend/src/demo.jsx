/**
 * 瀏覽器展示版（GitHub Pages）：後端跑在 Service Worker（sw.js）裡，資料存在這個瀏覽器的 IndexedDB。
 * 只有以 VITE_DEMO=1 建置時才會啟用（見 pages/build.mjs）。
 */
import { useState } from 'react';
import { setToken } from './api';

export const IS_DEMO = import.meta.env.VITE_DEMO === '1';
const BASE = import.meta.env.BASE_URL;
const RELOAD_FLAG = 'focusflow.demo.reloaded';

function waitForController(timeoutMs) {
  return new Promise((resolve) => {
    if (navigator.serviceWorker.controller) { resolve(true); return; }
    const timer = setTimeout(() => resolve(!!navigator.serviceWorker.controller), timeoutMs);
    navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(timer); resolve(true); }, { once: true });
  });
}

/** 註冊 Service Worker 並等它接管頁面、建立好示範資料 */
export async function startDemo() {
  if (!('serviceWorker' in navigator)) {
    throw new Error('這個瀏覽器不支援 Service Worker（或正在使用無痕／隱私模式），無法執行展示版。請改用最新版 Chrome、Edge、Firefox 或 Safari。');
  }
  await navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE });
  const reg = await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) reg.active?.postMessage('claim'); // 強制重新整理（Shift+F5）後重新接管
  const controlled = await waitForController(10000);
  if (!controlled) {
    if (!sessionStorage.getItem(RELOAD_FLAG)) {
      sessionStorage.setItem(RELOAD_FLAG, '1');
      window.location.reload();
      await new Promise(() => {}); // 等待重新載入
    }
    throw new Error('展示環境沒有成功啟動，請重新整理頁面再試一次。');
  }
  sessionStorage.removeItem(RELOAD_FLAG);
  const res = await fetch(`${BASE}__demo/status`);
  if (!res.ok) {
    const json = await res.json().catch(() => null);
    throw new Error(json?.error?.message || `展示環境啟動失敗（${res.status}）`);
  }
}

async function resetDemo() {
  const res = await fetch(`${BASE}__demo/reset`, { method: 'POST' });
  if (!res.ok) throw new Error('重置失敗，請稍後再試');
  setToken(null);
  window.location.href = BASE;
}

/** 左下角的展示版提示：說明資料只存在本機，可重置 */
export function DemoBadge() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(() => sessionStorage.getItem('focusflow.demo.badge') === 'hidden');
  if (hidden) return null;
  const onReset = async () => {
    if (!window.confirm('確定要重置展示資料嗎？你在這個瀏覽器新增的課程、影片、提問都會清除，回到初始示範資料。')) return;
    setBusy(true);
    try { await resetDemo(); } catch (e) { window.alert(e.message); setBusy(false); }
  };
  const hide = () => { sessionStorage.setItem('focusflow.demo.badge', 'hidden'); setHidden(true); };
  return (
    <div className={`demo-badge${open ? ' open' : ''}`} role="region" aria-label="展示版說明">
      {open ? (
        <>
          <div className="demo-badge-head">
            <b>瀏覽器展示版</b>
            <button type="button" className="demo-badge-x" onClick={() => setOpen(false)} aria-label="收合">×</button>
          </div>
          <p>整個系統（含後端）都在你的瀏覽器裡執行，資料只存在這台裝置，其他人看不到。AI 回答使用本機模板，LINE 與寄信請用側邊欄的模擬器與開發信箱。</p>
          <p className="demo-badge-accounts">示範帳號：student@focusflow.local／Student1234、teacher@focusflow.local／Teacher1234，管理員由頁尾「管理員入口」以 admin@focusflow.local／Admin1234 登入。</p>
          <div className="demo-badge-actions">
            <button type="button" className="btn btn-sm" onClick={onReset} disabled={busy}>{busy ? '重置中…' : '重置展示資料'}</button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={hide}>本次隱藏</button>
          </div>
        </>
      ) : (
        <button type="button" className="demo-badge-pill" onClick={() => setOpen(true)}>🧪 展示版</button>
      )}
    </div>
  );
}
