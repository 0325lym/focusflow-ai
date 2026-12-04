import { useEffect, useState } from 'react';
import { get, post, patch, qs } from '../../api';
import { useAuth, ROLE_LABEL } from '../../auth';
import { PageHeader, useAsync, Loading, ErrorBox, Badge, Modal, Field, fmtDateTime, fmtRelative, useToast, Avatar } from '../../ui';

function limitText(v, site) {
  if (v === null || v === undefined) return `預設（${site}）`;
  if (v === -1) return '不限';
  return `${v} 次`;
}

function EditUserModal({ open, onClose, target, onSaved }) {
  const { user: me, meta } = useAuth();
  const toast = useToast();
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open || !target) return;
    setError('');
    const l = target.dailyAskLimit;
    setForm({ name: target.name, role: target.role, isActive: target.isActive, limitMode: l === null || l === undefined ? 'default' : l === -1 ? 'unlimited' : 'custom', limit: l > 0 ? l : 10 });
  }, [open, target]);
  if (!form) return null;
  const self = target?._id === me._id;
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    const body = { name: form.name };
    if (!self) Object.assign(body, { role: form.role, isActive: form.isActive });
    if (form.role === 'student') body.dailyAskLimit = form.limitMode === 'default' ? null : form.limitMode === 'unlimited' ? -1 : Number(form.limit);
    setBusy(true);
    try { const u = await patch(`/admin/users/${target._id}`, body); toast.success('已更新使用者'); onSaved(u); onClose(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={`編輯使用者：${target?.email || ''}`}>
      <form className="stack" onSubmit={submit}>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <Field label="姓名" required><input className="input" value={form.name} maxLength={50} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></Field>
        <div className="grid-2">
          <Field label="身分" hint={self ? '不能變更自己的身分' : '變更身分會讓對方需要重新登入'}>
            <select className="input" value={form.role} disabled={self} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              {Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="帳號狀態" hint={self ? '不能停用自己的帳號' : '停用後立即無法登入，現有登入失效'}>
            <select className="input" value={form.isActive ? '1' : '0'} disabled={self} onChange={(e) => setForm({ ...form, isActive: e.target.value === '1' })}>
              <option value="1">啟用</option>
              <option value="0">停用</option>
            </select>
          </Field>
        </div>
        {form.role === 'student' && (
          <Field label="每日提問上限" hint={`全站預設每日 ${meta?.limits?.dailyAskLimit ?? 5} 次（網頁與 LINE 合併，台北時間每日重置）`}>
            <div className="row gap-sm wrap">
              <select className="input" style={{ maxWidth: 200 }} value={form.limitMode} onChange={(e) => setForm({ ...form, limitMode: e.target.value })}>
                <option value="default">跟隨全站預設</option>
                <option value="unlimited">不限次數</option>
                <option value="custom">自訂</option>
              </select>
              {form.limitMode === 'custom' && <input className="input" style={{ maxWidth: 120 }} type="number" min={0} max={1000} value={form.limit} onChange={(e) => setForm({ ...form, limit: e.target.value })} />}
            </div>
          </Field>
        )}
        <div className="row end"><button type="button" className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={busy}>{busy ? '儲存中…' : '儲存'}</button></div>
      </form>
    </Modal>
  );
}

function CreateUserModal({ open, onClose, onSaved }) {
  const { meta } = useAuth();
  const toast = useToast();
  const [form, setForm] = useState({ name: '', email: '', role: 'teacher', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setForm({ name: '', email: '', role: 'teacher', password: '' }); setError(''); } }, [open]);
  const gen = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    const arr = new Uint32Array(12);
    crypto.getRandomValues(arr);
    setForm({ ...form, password: [...arr].map((x) => chars[x % chars.length]).join('') });
  };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try { const u = await post('/admin/users', form); toast.success(`已建立 ${u.name} 的帳號，首次登入會要求變更密碼`); onSaved(u); onClose(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="建立帳號">
      <form className="stack" onSubmit={submit}>
        <p className="muted small">教師與管理員帳號只能由管理員建立。請將初始密碼以安全管道交給使用者。</p>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <div className="grid-2">
          <Field label="姓名" required><input className="input" value={form.name} maxLength={50} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></Field>
          <Field label="身分" required>
            <select className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              {Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Email" required><input className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></Field>
        <Field label="初始密碼" hint={`至少 ${meta?.limits?.passwordMinLength || 8} 個字元`} required>
          <div className="row gap-sm">
            <input className="input mono" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" required />
            <button type="button" className="btn btn-sm nowrap" onClick={gen}>隨機產生</button>
          </div>
        </Field>
        <div className="row end"><button type="button" className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={busy}>{busy ? '建立中…' : '建立'}</button></div>
      </form>
    </Modal>
  );
}

export default function AdminUsers() {
  const { meta } = useAuth();
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 300); return () => clearTimeout(t); }, [q]);
  const list = useAsync(() => get(`/admin/users${qs({ q: debounced, role })}`), [debounced, role]);
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const site = meta?.limits?.dailyAskLimit ?? 5;
  const onSaved = (u) => list.setData((xs) => {
    const arr = xs || [];
    return arr.some((x) => x._id === u._id) ? arr.map((x) => (x._id === u._id ? { ...x, ...u } : x)) : [u, ...arr];
  });

  return (
    <div className="page">
      <PageHeader title="使用者管理" subtitle="建立教師帳號、調整身分與停用帳號、設定學生每日提問上限"
        actions={<button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>＋ 建立帳號</button>} />
      <div className="toolbar">
        <input className="input" placeholder="搜尋姓名或 Email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="搜尋使用者" />
        <select className="input" value={role} onChange={(e) => setRole(e.target.value)} aria-label="身分篩選">
          <option value="">全部身分</option>
          {Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? <Loading /> : (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>使用者</th><th>身分</th><th>狀態</th><th>課程</th><th>提問</th><th>每日上限</th><th>LINE</th><th>最後登入</th><th /></tr></thead>
            <tbody>
              {(list.data || []).map((u) => (
                <tr key={u._id} className={u.isActive ? '' : 'row-muted'}>
                  <td>
                    <div className="row gap-sm"><Avatar user={u} size={30} /><div><div className="strong">{u.name}</div><div className="muted small">{u.email}{u.studentNo ? `・${u.studentNo}` : ''}</div></div></div>
                  </td>
                  <td><Badge tone={u.role === 'admin' ? 'violet' : u.role === 'teacher' ? 'blue' : 'gray'}>{ROLE_LABEL[u.role]}</Badge></td>
                  <td className="nowrap">{u.isActive ? <Badge tone="green">啟用</Badge> : <Badge tone="red">停用</Badge>}{u.mustChangePassword && <div className="muted small">待改密碼</div>}</td>
                  <td className="nowrap">{u.role === 'teacher' ? `授課 ${u.courseCount}` : u.role === 'student' ? `修課 ${u.enrollmentCount}` : '—'}</td>
                  <td>{u.questionCount}</td>
                  <td className="small nowrap">{u.role === 'student' ? limitText(u.dailyAskLimit, site) : '—'}</td>
                  <td>{u.lineBound ? <Badge tone="green">已綁定</Badge> : <span className="muted small">—</span>}</td>
                  <td className="muted small nowrap" title={fmtDateTime(u.lastLoginAt)}>{u.lastLoginAt ? fmtRelative(u.lastLoginAt) : '從未'}</td>
                  <td className="right nowrap"><button type="button" className="btn btn-sm" onClick={() => setEditing(u)}>編輯</button></td>
                </tr>
              ))}
              {!list.data?.length && <tr><td colSpan={9} className="center muted">沒有符合條件的使用者</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <EditUserModal open={!!editing} target={editing} onClose={() => setEditing(null)} onSaved={onSaved} />
      <CreateUserModal open={creating} onClose={() => setCreating(false)} onSaved={onSaved} />
    </div>
  );
}
