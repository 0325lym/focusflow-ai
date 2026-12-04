import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { get, postForm } from '../api';
import { Modal, Field, useToast, Tabs, Badge, fmtDateTime, charLen, Loading } from '../ui';

const MAX_FILES = 3;
const MAX_BYTES = 10 * 1024 * 1024;
const STATUS_TONE = { open: 'amber', in_progress: 'blue', resolved: 'green', closed: 'gray' };

export default function FeedbackModal({ open, onClose }) {
  const loc = useLocation();
  const toast = useToast();
  const [tab, setTab] = useState('new');
  const [opts, setOpts] = useState(null);
  const [mine, setMine] = useState(null);
  const [form, setForm] = useState({ category: '', severity: 'medium', description: '' });
  const [files, setFiles] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError('');
    get('/feedback/options').then(setOpts).catch((e) => setError(e.message));
  }, [open]);

  useEffect(() => {
    if (open && tab === 'mine') get('/feedback/mine').then(setMine).catch((e) => setError(e.message));
  }, [open, tab]);

  const filesRef = useRef(files);
  filesRef.current = files;
  useEffect(() => () => filesRef.current.forEach((f) => URL.revokeObjectURL(f.preview)), []);

  const pick = (e) => {
    const chosen = [...e.target.files];
    e.target.value = '';
    const next = [...files];
    for (const f of chosen) {
      if (next.length >= MAX_FILES) { setError('截圖最多 3 張'); break; }
      if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { setError(`「${f.name}」不是 JPEG、PNG 或 WebP 圖片`); continue; }
      if (f.size > MAX_BYTES) { setError(`「${f.name}」超過 10 MiB`); continue; }
      next.push({ file: f, preview: URL.createObjectURL(f) });
    }
    setFiles(next);
  };

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!form.category) { setError('請選擇回報類型'); return; }
    if (!form.description.trim()) { setError('請描述遇到的狀況'); return; }
    const fd = new FormData();
    fd.append('category', form.category);
    fd.append('severity', form.severity);
    fd.append('description', form.description);
    fd.append('page', loc.pathname + loc.search);
    files.forEach((f) => fd.append('screenshots', f.file, f.file.name));
    setBusy(true);
    try {
      await postForm('/feedback', fd);
      toast.success('已收到你的回報，管理員處理後會更新狀態');
      setForm({ category: '', severity: 'medium', description: '' });
      files.forEach((f) => URL.revokeObjectURL(f.preview));
      setFiles([]);
      setTab('mine');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="回報問題" size="md">
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'new', label: '新增回報' }, { value: 'mine', label: '我的回報' }]} />
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {tab === 'new' && (
        !opts ? <Loading /> : (
          <form onSubmit={submit} className="stack">
            <div className="grid-2">
              <Field label="回報類型" required>
                <select className="input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                  <option value="">請選擇…</option>
                  {Object.entries(opts.categories).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </Field>
              <Field label="影響程度" required>
                <select className="input" value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value })}>
                  {Object.entries(opts.severities).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </Field>
            </div>
            <Field label="狀況描述" required hint={`${charLen(form.description)}/2000　建議寫下操作步驟、看到的訊息與預期結果`}>
              <textarea className="input" rows={5} maxLength={2000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </Field>
            <Field label={`截圖（選填，最多 ${MAX_FILES} 張，每張 10 MiB 內）`}>
              <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={pick} disabled={files.length >= MAX_FILES} />
            </Field>
            {files.length > 0 && (
              <div className="thumbs">
                {files.map((f, i) => (
                  <div key={f.preview} className="thumb">
                    <img src={f.preview} alt={`截圖 ${i + 1}`} />
                    <button type="button" className="thumb-x" aria-label={`移除截圖 ${i + 1}`} onClick={() => { URL.revokeObjectURL(f.preview); setFiles(files.filter((_, j) => j !== i)); }}>✕</button>
                  </div>
                ))}
              </div>
            )}
            <div className="muted small">目前頁面：{loc.pathname}（會一併送出，方便定位問題）</div>
            <div className="row end">
              <button type="button" className="btn" onClick={onClose}>取消</button>
              <button className="btn btn-primary" disabled={busy}>{busy ? '送出中…' : '送出回報'}</button>
            </div>
          </form>
        )
      )}
      {tab === 'mine' && (
        !mine ? <Loading /> : !mine.length ? <div className="muted center pad">你還沒有提交過回報</div> : (
          <div className="stack">
            {mine.map((f) => (
              <div key={f._id} className="card card-flat">
                <div className="row between">
                  <span className="strong">{opts?.categories?.[f.category] || f.category}</span>
                  <Badge tone={STATUS_TONE[f.status]}>{opts?.statuses?.[f.status] || f.status}</Badge>
                </div>
                <p className="pre-wrap">{f.description}</p>
                {f.adminNote && <div className="note">管理員回覆：{f.adminNote}</div>}
                <div className="muted small">{fmtDateTime(f.createdAt)}</div>
              </div>
            ))}
          </div>
        )
      )}
    </Modal>
  );
}
