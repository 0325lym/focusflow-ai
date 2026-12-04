import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { get, patch, post, qs } from '../api';
import { useAuth } from '../auth';
import { fmtRelative, useInterval, useToast, Spinner, charLen } from '../ui';

function AnnouncementForm({ onSent }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await post('/notifications/announcements', { title, body, urgent });
      toast.success(`公告已送出給 ${r.delivered} 位學生`);
      setTitle(''); setBody(''); setUrgent(false);
      onSent?.();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="announce-form" onSubmit={submit}>
      <div className="strong small">發布系統公告（送給所有啟用中的學生）</div>
      <input className="input" placeholder="公告標題（最多 80 字）" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} required />
      <textarea className="input" placeholder="公告內容" rows={3} value={body} maxLength={2000} onChange={(e) => setBody(e.target.value)} required />
      <div className="row between">
        <label className="check"><input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> 標示為緊急</label>
        <span className="muted small">{charLen(body)}/2000</span>
      </div>
      <button className="btn btn-primary btn-sm" disabled={busy || !title.trim() || !body.trim()}>{busy ? '送出中…' : '發布公告'}</button>
    </form>
  );
}

export default function NotificationBell() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ items: [], unreadCount: 0, hasMore: false, nextBefore: null });
  const [loading, setLoading] = useState(false);
  const [showAnnounce, setShowAnnounce] = useState(false);
  const ref = useRef(null);
  const navigate = useNavigate();
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      const d = await get('/notifications');
      setData(d);
    } catch { /* 背景輪詢失敗不打擾使用者 */ }
  }, []);

  useEffect(() => { load(); }, [load]);
  useInterval(load, 45000);

  useEffect(() => {
    const onDoc = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const loadMore = async () => {
    setLoading(true);
    try {
      const d = await get(`/notifications${qs({ before: data.nextBefore })}`);
      setData((cur) => ({ ...d, items: [...cur.items, ...d.items.filter((n) => !cur.items.some((x) => x._id === n._id))] }));
    } catch (e) { toast.error(e); } finally { setLoading(false); }
  };

  const openItem = async (n) => {
    if (!n.readAt) {
      try {
        await patch(`/notifications/${n._id}/read`);
        setData((d) => ({ ...d, unreadCount: Math.max(0, d.unreadCount - 1), items: d.items.map((x) => (x._id === n._id ? { ...x, readAt: new Date().toISOString() } : x)) }));
      } catch { /* ignore */ }
    }
    if (n.link) { setOpen(false); navigate(n.link); }
  };

  const readAll = async () => {
    try {
      await post('/notifications/read-all');
      setData((d) => ({ ...d, unreadCount: 0, items: d.items.map((x) => ({ ...x, readAt: x.readAt || new Date().toISOString() })) }));
    } catch (e) { toast.error(e); }
  };

  return (
    <div className="bell" ref={ref}>
      <button type="button" className="icon-btn bell-btn" onClick={() => { setOpen((v) => !v); if (!open) load(); }}
        aria-label={`通知${data.unreadCount ? `，${data.unreadCount} 則未讀` : ''}`} aria-expanded={open}>
        🔔{data.unreadCount > 0 && <span className="bell-dot">{data.unreadCount > 99 ? '99+' : data.unreadCount}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="dialog" aria-label="通知">
          <div className="bell-head">
            <span className="strong">通知</span>
            <div className="row gap-sm">
              {user.role === 'admin' && <button type="button" className="link-btn" onClick={() => setShowAnnounce((v) => !v)}>{showAnnounce ? '收起' : '＋ 發布公告'}</button>}
              {data.unreadCount > 0 && <button type="button" className="link-btn" onClick={readAll}>全部標為已讀</button>}
            </div>
          </div>
          {user.role === 'admin' && showAnnounce && <AnnouncementForm onSent={() => setShowAnnounce(false)} />}
          <div className="bell-list">
            {!data.items.length && <div className="muted center pad">目前沒有通知</div>}
            {data.items.map((n) => (
              <button type="button" key={n._id} className={`bell-item${n.readAt ? '' : ' unread'}${n.urgent ? ' urgent' : ''}`} onClick={() => openItem(n)}>
                <div className="row between">
                  <span className="strong">{n.urgent && <span className="badge badge-red">緊急</span>} {n.title}</span>
                  {!n.readAt && <span className="unread-dot" aria-label="未讀" />}
                </div>
                {n.body && <div className="bell-body">{n.body}</div>}
                <div className="muted small">{fmtRelative(n.createdAt)}</div>
              </button>
            ))}
            {data.hasMore && (
              <button type="button" className="btn btn-sm btn-block" onClick={loadMore} disabled={loading}>{loading ? <Spinner small /> : '載入更多'}</button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
