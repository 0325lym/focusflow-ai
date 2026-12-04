import { useState } from 'react';
import { Link } from 'react-router-dom';
import { patch, post, postForm, setToken } from '../api';
import { useAuth, ROLE_LABEL } from '../auth';
import { Avatar, Field, PageHeader, useToast, fmtDateTime, Badge } from '../ui';

const AVATAR_MAX = 1024 * 1024;

export default function Profile() {
  const { user, setUser, meta } = useAuth();
  const toast = useToast();
  const [info, setInfo] = useState({ name: user.name, email: user.email, currentPassword: '' });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [busy, setBusy] = useState('');
  const [errors, setErrors] = useState({});
  const min = meta?.limits?.passwordMinLength || 8;
  const emailChanged = info.email.trim().toLowerCase() !== user.email;

  const uploadAvatar = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { toast.error('頭像只接受 JPEG、PNG 或 WebP'); return; }
    if (f.size > AVATAR_MAX) { toast.error('頭像大小不可超過 1 MiB'); return; }
    const fd = new FormData();
    fd.append('avatar', f);
    setBusy('avatar');
    try {
      const u = await postForm('/auth/avatar', fd);
      setUser(u);
      toast.success('頭像已更新');
    } catch (err) { toast.error(err); } finally { setBusy(''); }
  };

  const saveInfo = async (e) => {
    e.preventDefault();
    setErrors({});
    setBusy('info');
    try {
      const body = { name: info.name };
      if (emailChanged) Object.assign(body, { email: info.email, currentPassword: info.currentPassword });
      const u = await patch('/auth/me', body);
      setUser(u);
      setInfo({ name: u.name, email: u.email, currentPassword: '' });
      toast.success('個人資料已更新');
    } catch (err) {
      setErrors({ info: err.message });
    } finally { setBusy(''); }
  };

  const changePw = async (e) => {
    e.preventDefault();
    setErrors({});
    if (pw.newPassword !== pw.confirm) { setErrors({ pw: '兩次輸入的新密碼不一致' }); return; }
    if (pw.newPassword.length < min) { setErrors({ pw: `新密碼至少 ${min} 個字元` }); return; }
    setBusy('pw');
    try {
      const r = await post('/auth/change-password', { currentPassword: pw.currentPassword, newPassword: pw.newPassword });
      if (r.token) setToken(r.token);
      const { token, ...u } = r;
      setUser(u);
      setPw({ currentPassword: '', newPassword: '', confirm: '' });
      toast.success('密碼已變更，其他裝置上的登入已一併登出');
    } catch (err) {
      setErrors({ pw: err.message });
    } finally { setBusy(''); }
  };

  return (
    <div className="page">
      <PageHeader title="個人資料" subtitle="管理你的頭像、姓名、登入 Email 與密碼" />
      <div className="grid-profile">
        <div className="card center-col">
          <Avatar user={user} self size={112} />
          <div className="strong big">{user.name}</div>
          <Badge tone="brand">{ROLE_LABEL[user.role]}</Badge>
          {user.studentNo && <div className="muted">學號：{user.studentNo}</div>}
          <label className="btn btn-sm">
            {busy === 'avatar' ? '上傳中…' : '更換頭像'}
            <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={uploadAvatar} disabled={busy === 'avatar'} />
          </label>
          <div className="muted small">JPEG／PNG／WebP，1 MiB 以內</div>
          <hr />
          <div className="kv"><span>加入時間</span><span>{fmtDateTime(user.createdAt)}</span></div>
          {user.role === 'student' && (
            <div className="kv"><span>LINE 綁定</span><span>{user.lineBound ? <Badge tone="green">已綁定</Badge> : <Link to="/student/line">尚未綁定</Link>}</span></div>
          )}
        </div>
        <div className="stack">
          <form className="card stack" onSubmit={saveInfo}>
            <h2>基本資料</h2>
            {errors.info && <div className="alert alert-error" role="alert">{errors.info}</div>}
            <Field label="姓名" required><input className="input" value={info.name} maxLength={50} onChange={(e) => setInfo({ ...info, name: e.target.value })} required /></Field>
            <Field label="登入 Email" required><input className="input" type="email" value={info.email} onChange={(e) => setInfo({ ...info, email: e.target.value })} required /></Field>
            {emailChanged && (
              <Field label="目前密碼" hint="變更 Email 需要驗證目前密碼" required>
                <input className="input" type="password" value={info.currentPassword} onChange={(e) => setInfo({ ...info, currentPassword: e.target.value })} autoComplete="current-password" required />
              </Field>
            )}
            <div className="row end"><button className="btn btn-primary" disabled={busy === 'info'}>{busy === 'info' ? '儲存中…' : '儲存'}</button></div>
          </form>
          <form className="card stack" onSubmit={changePw}>
            <h2>變更密碼</h2>
            {user.mustChangePassword && <div className="alert alert-warn">你目前使用初始密碼，請設定新密碼。</div>}
            {errors.pw && <div className="alert alert-error" role="alert">{errors.pw}</div>}
            <Field label="目前密碼" required><input className="input" type="password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} autoComplete="current-password" required /></Field>
            <div className="grid-2">
              <Field label="新密碼" hint={`至少 ${min} 個字元`} required><input className="input" type="password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} autoComplete="new-password" required /></Field>
              <Field label="確認新密碼" required><input className="input" type="password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} autoComplete="new-password" required /></Field>
            </div>
            <div className="row end"><button className="btn btn-primary" disabled={busy === 'pw'}>{busy === 'pw' ? '變更中…' : '變更密碼'}</button></div>
          </form>
        </div>
      </div>
    </div>
  );
}
