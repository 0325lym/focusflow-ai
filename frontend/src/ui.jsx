/** 共用 UI 元件與格式化工具 */
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { fetchBlobUrl } from './api';

// ---------------- 格式化 ----------------
export function fmtSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(r).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const dtf = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const df = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit' });
export const fmtDateTime = (iso) => (iso ? dtf.format(new Date(iso)) : '—');
export const fmtDay = (iso) => (iso ? df.format(new Date(iso)) : '—');

export function fmtRelative(iso) {
  if (!iso) return '—';
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return '剛剛';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分鐘前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小時前`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
  return fmtDateTime(iso);
}

export function fmtBytes(n) {
  if (!n && n !== 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export const charLen = (s) => [...String(s || '')].length;

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

// ---------------- Hooks ----------------
export function useAsync(fn, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const seq = useRef(0);
  const run = useCallback(async ({ silent = false } = {}) => {
    const my = ++seq.current;
    if (!silent) setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await fn();
      if (my === seq.current) setState({ data, error: null, loading: false });
      return data;
    } catch (error) {
      if (my === seq.current) setState((s) => ({ data: silent ? s.data : null, error, loading: false }));
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { run(); }, [run]);
  const setData = useCallback((updater) => setState((s) => ({ ...s, data: typeof updater === 'function' ? updater(s.data) : updater })), []);
  return { ...state, reload: run, setData };
}

export function useInterval(fn, ms, enabled = true) {
  const saved = useRef(fn);
  useEffect(() => { saved.current = fn; }, [fn]);
  useEffect(() => {
    if (!enabled || !ms) return undefined;
    const id = setInterval(() => saved.current(), ms);
    return () => clearInterval(id);
  }, [ms, enabled]);
}

export function useDocumentTitle(title) {
  useEffect(() => { document.title = title ? `${title}｜FocusFlow AI` : 'FocusFlow AI'; }, [title]);
}

// ---------------- Toast ----------------
const ToastCtx = createContext(null);
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((tone, text, ms = 3800) => {
    const id = Math.random().toString(36).slice(2);
    setItems((xs) => [...xs, { id, tone, text }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), ms);
  }, []);
  const api = useRef(null);
  if (!api.current) {
    api.current = {
      success: (t) => push('success', t),
      error: (t) => push('error', typeof t === 'string' ? t : (t?.message || '發生錯誤'), 5500),
      info: (t) => push('info', t),
    };
  }
  return (
    <ToastCtx.Provider value={api.current}>
      {children}
      <div className="toast-stack" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            <span className="toast-icon" aria-hidden="true">{t.tone === 'success' ? '✓' : t.tone === 'error' ? '!' : 'i'}</span>
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---------------- Modal / Confirm ----------------
export function Modal({ open, onClose, title, children, footer, size = 'md', dismissible = true }) {
  const titleId = useId();
  const boxRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const prev = document.activeElement;
    const onKey = (e) => { if (e.key === 'Escape' && dismissible) onClose?.(); };
    document.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    setTimeout(() => {
      const el = boxRef.current?.querySelector('[data-autofocus], input:not([type=hidden]), textarea, select, button');
      el?.focus();
    }, 30);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
      prev?.focus?.();
    };
  }, [open, onClose, dismissible]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && dismissible) onClose?.(); }}>
      <div className={`modal modal-${size}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={boxRef}>
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          {dismissible && <button type="button" className="icon-btn" onClick={onClose} aria-label="關閉">✕</button>}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

const ConfirmCtx = createContext(null);
export function ConfirmProvider({ children }) {
  const [state, setState] = useState(null);
  const confirm = useCallback((opts) => new Promise((resolve) => {
    setState({ title: '請確認', confirmText: '確定', cancelText: '取消', danger: false, ...opts, resolve });
  }), []);
  const close = (v) => { state?.resolve(v); setState(null); };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      <Modal open={!!state} onClose={() => close(false)} title={state?.title} size="sm"
        footer={(
          <>
            <button type="button" className="btn" onClick={() => close(false)}>{state?.cancelText}</button>
            <button type="button" className={`btn ${state?.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => close(true)} data-autofocus>{state?.confirmText}</button>
          </>
        )}>
        <div className="confirm-text">{state?.message}</div>
      </Modal>
    </ConfirmCtx.Provider>
  );
}
export const useConfirm = () => useContext(ConfirmCtx);

// ---------------- 小元件 ----------------
export const Spinner = ({ small }) => <span className={`spinner${small ? ' spinner-sm' : ''}`} role="progressbar" aria-label="載入中" />;

export function Loading({ text = '載入中…' }) {
  return <div className="loading"><Spinner /> <span>{text}</span></div>;
}

export function ErrorBox({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="alert alert-error" role="alert">
      <span>{error.message || String(error)}</span>
      {onRetry && <button type="button" className="btn btn-sm" onClick={() => onRetry()}>重試</button>}
    </div>
  );
}

export function Empty({ icon = '📭', title, children }) {
  return (
    <div className="empty">
      <div className="empty-icon" aria-hidden="true">{icon}</div>
      {title && <div className="empty-title">{title}</div>}
      {children && <div className="empty-text">{children}</div>}
    </div>
  );
}

export function Badge({ tone = 'gray', children, title }) {
  return <span className={`badge badge-${tone}`} title={title}>{children}</span>;
}

export const STAGE_LABEL = {
  queued: '排隊中', starting: '啟動中', transcribing: '語音轉文字', segmenting: '切分段落', embedding: '產生向量', publishing: '發布片段', done: '完成', failed: '失敗',
};

export function ProcessingBadge({ processing }) {
  const st = processing?.status;
  if (st === 'completed') return <Badge tone="green">處理完成</Badge>;
  if (st === 'failed') return <Badge tone="red" title={processing.error || ''}>處理失敗</Badge>;
  if (st === 'processing') return <Badge tone="blue"><Spinner small /> {STAGE_LABEL[processing.stage] || '處理中'}</Badge>;
  if (st === 'queued') return <Badge tone="amber">排隊中</Badge>;
  return <Badge>未知</Badge>;
}

export function YoutubeBadge({ yt }) {
  if (!yt?.status) return null;
  const sim = yt.simulated ? '（模擬）' : '';
  if (yt.status === 'uploaded') return <Badge tone="green" title={yt.youtubeVideoId}>YouTube 已上傳{sim}</Badge>;
  if (yt.status === 'uploading') return <Badge tone="blue"><Spinner small /> YouTube 上傳中</Badge>;
  if (yt.status === 'failed') return <Badge tone="red" title={yt.error || ''}>YouTube 上傳失敗</Badge>;
  return <Badge>{yt.status}</Badge>;
}

export function ProgressBar({ value, label, tone = 'brand' }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return (
    <div className="progress" role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} aria-label={label || '進度'}>
      <div className={`progress-bar progress-${tone}`} style={{ width: `${v}%` }} />
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} type="button" role="tab" aria-selected={value === t.value}
          className={`tab${value === t.value ? ' active' : ''}`} onClick={() => onChange(t.value)}>
          {t.label}{t.count !== undefined && <span className="tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function StatCard({ label, value, hint, icon, tone = 'brand' }) {
  return (
    <div className={`stat-card stat-${tone}`}>
      <div className="stat-top">
        <span className="stat-label">{label}</span>
        {icon && <span className="stat-icon" aria-hidden="true">{icon}</span>}
      </div>
      <div className="stat-value">{value ?? '—'}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

export function Avatar({ user, size = 36, self = false }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let revoked = null;
    let alive = true;
    if (self && user?.hasAvatar) {
      fetchBlobUrl('/auth/avatar').then((u) => { if (alive) { setUrl(u); revoked = u; } else URL.revokeObjectURL(u); }).catch(() => setUrl(null));
    } else setUrl(null);
    return () => { alive = false; if (revoked) URL.revokeObjectURL(revoked); };
  }, [self, user?.hasAvatar, user?.avatarVersion]);
  const initial = (user?.name || '?').slice(0, 1);
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.42 }} aria-hidden="true">
      {url ? <img src={url} alt="" /> : initial}
    </span>
  );
}

export function Field({ label, hint, error, children, required }) {
  return (
    <label className="field">
      <span className="field-label">{label}{required && <span className="req" aria-hidden="true"> *</span>}</span>
      {children}
      {hint && !error && <span className="field-hint">{hint}</span>}
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  useDocumentTitle(title);
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="page-sub">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}
