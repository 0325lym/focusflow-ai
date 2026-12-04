import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { get, patch, qs, fetchBlobUrl } from '../../api';
import { ROLE_LABEL } from '../../auth';
import { PageHeader, useAsync, Loading, ErrorBox, Badge, Modal, Field, fmtDateTime, fmtRelative, useToast, Empty } from '../../ui';

const STATUS_TONE = { open: 'amber', in_progress: 'blue', resolved: 'green', closed: 'gray' };
const SEV_TONE = { low: 'gray', medium: 'blue', high: 'amber', critical: 'red' };

function Attachment({ att }) {
  const [url, setUrl] = useState(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let u = null;
    fetchBlobUrl(`/feedback/attachments/${att._id}`).then((x) => { u = x; setUrl(x); }).catch(() => setErr(true));
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [att._id]);
  if (err) return <div className="thumb muted small">無法載入</div>;
  if (!url) return <div className="thumb muted small">載入中…</div>;
  return <a href={url} target="_blank" rel="noreferrer" className="thumb"><img src={url} alt={att.originalName || '截圖'} /></a>;
}

function DetailModal({ item, opts, onClose, onSaved }) {
  const toast = useToast();
  const [status, setStatus] = useState(item?.status);
  const [note, setNote] = useState(item?.adminNote || '');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setStatus(item?.status); setNote(item?.adminNote || ''); }, [item]);
  if (!item) return null;
  const save = async () => {
    setBusy(true);
    try { const r = await patch(`/admin/feedback/${item._id}`, { status, adminNote: note }); toast.success('已更新回報狀態'); onSaved(r); onClose(); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <Modal open={!!item} onClose={onClose} title="問題回報詳情" size="lg"
      footer={<><button type="button" className="btn" onClick={onClose}>關閉</button><button type="button" className="btn btn-primary" disabled={busy} onClick={save}>{busy ? '儲存中…' : '儲存'}</button></>}>
      <div className="kv-grid">
        <span>回報者</span><span>{item.userName}（{ROLE_LABEL[item.role]}）{item.userEmail}</span>
        <span>類型</span><span>{opts.categories[item.category]}</span>
        <span>影響程度</span><span><Badge tone={SEV_TONE[item.severity]}>{opts.severities[item.severity]}</Badge></span>
        <span>發生頁面</span><span className="mono small">{item.page || '—'}</span>
        <span>回報時間</span><span>{fmtDateTime(item.createdAt)}</span>
        {item.handledByName && <><span>最後處理</span><span>{item.handledByName}・{fmtDateTime(item.handledAt)}</span></>}
      </div>
      <div className="card card-flat pre-wrap">{item.description}</div>
      {item.attachments?.length > 0 && <div className="thumbs">{item.attachments.map((a) => <Attachment key={a._id} att={a} />)}</div>}
      <div className="grid-2">
        <Field label="處理狀態">
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
            {Object.entries(opts.statuses).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
      </div>
      <Field label="處理備註（回報者看得到）"><textarea className="input" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </Modal>
  );
}

export default function AdminFeedback() {
  const [params, setParams] = useSearchParams();
  const filters = { category: params.get('category') || '', severity: params.get('severity') || '', status: params.get('status') || '' };
  const opts = useAsync(() => get('/feedback/options'), []);
  const list = useAsync(() => get(`/admin/feedback${qs(filters)}`), [filters.category, filters.severity, filters.status]);
  const [open, setOpen] = useState(null);
  const setF = (k, v) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); setParams(n, { replace: true }); };

  return (
    <div className="page">
      <PageHeader title="問題回報" subtitle="學生與教師回報的系統問題，可篩選並更新處理狀態" />
      {opts.data && (
        <div className="toolbar">
          <select className="input" value={filters.status} onChange={(e) => setF('status', e.target.value)} aria-label="狀態">
            <option value="">全部狀態</option>
            {Object.entries(opts.data.statuses).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select className="input" value={filters.category} onChange={(e) => setF('category', e.target.value)} aria-label="類型">
            <option value="">全部類型</option>
            {Object.entries(opts.data.categories).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select className="input" value={filters.severity} onChange={(e) => setF('severity', e.target.value)} aria-label="影響程度">
            <option value="">全部影響程度</option>
            {Object.entries(opts.data.severities).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
      )}
      <ErrorBox error={list.error || opts.error} onRetry={list.reload} />
      {list.loading || opts.loading ? <Loading /> : !list.data?.length ? <Empty icon="🛠️" title="沒有符合條件的回報" /> : (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>描述</th><th>類型</th><th>影響</th><th>回報者</th><th>截圖</th><th>狀態</th><th>時間</th></tr></thead>
            <tbody>
              {list.data.map((f) => (
                <tr key={f._id} className="clickable" onClick={() => setOpen(f)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(f); }}>
                  <td className="two-lines" style={{ maxWidth: 360 }}>{f.description}</td>
                  <td className="small">{opts.data.categories[f.category]}</td>
                  <td><Badge tone={SEV_TONE[f.severity]}>{opts.data.severities[f.severity]}</Badge></td>
                  <td className="small">{f.userName}<div className="muted">{ROLE_LABEL[f.role]}</div></td>
                  <td>{f.attachments?.length || 0}</td>
                  <td><Badge tone={STATUS_TONE[f.status]}>{opts.data.statuses[f.status]}</Badge></td>
                  <td className="muted small nowrap">{fmtRelative(f.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {opts.data && <DetailModal item={open} opts={opts.data} onClose={() => setOpen(null)} onSaved={(r) => list.setData((xs) => xs.map((x) => (x._id === r._id ? { ...x, ...r } : x)))} />}
    </div>
  );
}
