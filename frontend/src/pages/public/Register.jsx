import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth';
import { Field, useDocumentTitle } from '../../ui';

export default function Register() {
  const { register, meta } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '', password2: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const min = meta?.limits?.passwordMinLength || 8;
  useDocumentTitle('學生註冊');

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (form.password !== form.password2) { setError('兩次輸入的密碼不一致'); return; }
    if (form.password.length < min) { setError(`密碼至少 ${min} 個字元`); return; }
    setBusy(true);
    try {
      await register({ name: form.name, email: form.email, password: form.password });
      navigate('/student/dashboard', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <div className="auth-page">
      <div className="auth-card">
        <Link to="/" className="brand"><span className="brand-mark" aria-hidden="true">F</span><span className="brand-text">FocusFlow <b>AI</b></span></Link>
        <h1>學生註冊</h1>
        <p className="muted">註冊後由授課老師把你加入課程，就能開始看課與提問。</p>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <form className="stack" onSubmit={submit}>
          <Field label="姓名" required><input className="input" value={form.name} maxLength={50} onChange={set('name')} autoComplete="name" required /></Field>
          <Field label="Email" hint="請使用老師名單上的 Email，老師才能把你加入課程" required>
            <input className="input" type="email" value={form.email} onChange={set('email')} autoComplete="email" required />
          </Field>
          <Field label="密碼" hint={`至少 ${min} 個字元`} required>
            <input className="input" type="password" value={form.password} onChange={set('password')} autoComplete="new-password" required />
          </Field>
          <Field label="確認密碼" required>
            <input className="input" type="password" value={form.password2} onChange={set('password2')} autoComplete="new-password" required />
          </Field>
          <button className="btn btn-primary btn-block btn-lg" disabled={busy}>{busy ? '建立中…' : '建立帳號'}</button>
        </form>
        <p className="muted small center">已經有帳號了？<Link to="/login">登入</Link></p>
      </div>
    </div>
  );
}
