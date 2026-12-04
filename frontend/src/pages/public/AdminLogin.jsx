import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth';
import { Field, useDocumentTitle } from '../../ui';
import { ForgotPasswordModal } from './Login';

export default function AdminLogin() {
  const { login, logout, user, status, notice, setNotice, meta } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);
  const navigate = useNavigate();
  useDocumentTitle('管理員登入');

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await login({ email, password, role: 'admin', portal: 'admin' });
      navigate('/admin/overview', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page auth-admin">
      <div className="auth-card">
        <div className="brand"><span className="brand-mark dark" aria-hidden="true">F</span><span className="brand-text">FocusFlow <b>Admin</b></span></div>
        <h1>管理員登入</h1>
        {status === 'authenticated' && user && user.role !== 'admin' && (
          <div className="alert alert-warn">你目前以非管理員身分登入（{user.name}）。<button type="button" className="link-btn" onClick={logout}>先登出</button></div>
        )}
        {notice && <div className="alert alert-warn" role="alert">{notice}<button type="button" className="link-btn" onClick={() => setNotice(null)}>知道了</button></div>}
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <form className="stack" onSubmit={submit}>
          <Field label="管理員 Email" required>
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
          </Field>
          <Field label="密碼" required>
            <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </Field>
          <button className="btn btn-dark btn-block btn-lg" disabled={busy}>{busy ? '登入中…' : '登入管理後台'}</button>
          <button type="button" className="link-btn" onClick={() => setForgot(true)}>忘記密碼？</button>
        </form>
        {meta?.features?.devTools && (
          <div className="demo-box">
            <div className="small strong">本機示範帳號</div>
            <button type="button" className="link-btn" onClick={() => { setEmail('admin@focusflow.local'); setPassword('Admin1234'); }}>帶入示範管理員帳號</button>
          </div>
        )}
        <p className="muted small center"><Link to="/login">← 回到學生／教師登入</Link></p>
      </div>
      <ForgotPasswordModal open={forgot} initialEmail={email} onClose={(em) => { setForgot(false); if (em) setEmail(em); }} />
    </div>
  );
}
