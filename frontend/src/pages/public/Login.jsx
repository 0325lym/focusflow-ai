import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { post } from '../../api';
import { useAuth, HOME_OF } from '../../auth';
import { Field, Modal, useDocumentTitle, useToast } from '../../ui';

const DEMO = {
  student: { email: 'student@focusflow.local', password: 'Student1234' },
  teacher: { email: 'teacher@focusflow.local', password: 'Teacher1234' },
};

export function ForgotPasswordModal({ open, onClose, initialEmail = '' }) {
  const { meta } = useAuth();
  const toast = useToast();
  const [step, setStep] = useState(1);
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => { if (open) { setStep(1); setEmail(initialEmail); setCode(''); setPw(''); setPw2(''); setError(''); } }, [open, initialEmail]);
  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const send = async (e) => {
    e?.preventDefault();
    setError('');
    setBusy(true);
    try {
      const r = await post('/auth/forgot-password', { email });
      setStep(2);
      setCooldown(r.resendAfterSec || 60);
      toast.info(r.message);
    } catch (err) {
      setError(err.message);
      if (err.details?.retryAfterSec) { setCooldown(err.details.retryAfterSec); setStep(2); }
    } finally {
      setBusy(false);
    }
  };

  const reset = async (e) => {
    e.preventDefault();
    setError('');
    if (pw !== pw2) { setError('兩次輸入的新密碼不一致'); return; }
    if (pw.length < (meta?.limits?.passwordMinLength || 8)) { setError(`密碼至少 ${meta?.limits?.passwordMinLength || 8} 個字元`); return; }
    setBusy(true);
    try {
      await post('/auth/reset-password', { email, code, newPassword: pw });
      toast.success('密碼已重設，請用新密碼登入');
      onClose(email);
    } catch (err) {
      setError(err.message);
      if (err.code === 'RESET_CODE_EXPIRED') setStep(1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={() => onClose()} title="忘記密碼" size="sm">
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {step === 1 ? (
        <form className="stack" onSubmit={send}>
          <p className="muted">輸入註冊時使用的 Email，我們會寄出 6 位數驗證碼（10 分鐘內有效）。</p>
          <Field label="Email" required>
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
          </Field>
          <button className="btn btn-primary btn-block" disabled={busy || cooldown > 0}>{busy ? '寄送中…' : cooldown > 0 ? `請稍候 ${cooldown} 秒` : '寄送驗證碼'}</button>
        </form>
      ) : (
        <form className="stack" onSubmit={reset}>
          <p className="muted">若 <b>{email}</b> 已註冊，驗證碼已寄出。驗證碼輸入錯誤 5 次即失效。</p>
          {meta?.mail?.mode === 'outbox' && (
            <div className="alert alert-info">本機開發模式未設定 SMTP，信件會存到 <a href={`${import.meta.env.BASE_URL}dev/mail`} target="_blank" rel="noreferrer">開發信箱</a>。</div>
          )}
          <Field label="6 位數驗證碼" required>
            <input className="input code-input" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required />
          </Field>
          <Field label="新密碼" hint={`至少 ${meta?.limits?.passwordMinLength || 8} 個字元`} required>
            <input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" required />
          </Field>
          <Field label="確認新密碼" required>
            <input className="input" type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" required />
          </Field>
          <button className="btn btn-primary btn-block" disabled={busy || code.length !== 6}>{busy ? '處理中…' : '重設密碼'}</button>
          <button type="button" className="link-btn" disabled={cooldown > 0 || busy} onClick={send}>{cooldown > 0 ? `${cooldown} 秒後可重新寄送` : '沒收到？重新寄送驗證碼'}</button>
        </form>
      )}
    </Modal>
  );
}

export default function Login() {
  const { login, notice, setNotice, meta } = useAuth();
  const [params] = useSearchParams();
  const [role, setRole] = useState(params.get('role') === 'teacher' ? 'teacher' : 'student');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);
  const navigate = useNavigate();
  const loc = useLocation();
  useDocumentTitle('登入');

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const u = await login({ email, password, role });
      const from = loc.state?.from;
      navigate(from && from.startsWith(`/${u.role}`) ? from : HOME_OF[u.role], { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <Link to="/" className="brand"><span className="brand-mark" aria-hidden="true">F</span><span className="brand-text">FocusFlow <b>AI</b></span></Link>
        <h1>登入</h1>
        {notice && <div className="alert alert-warn" role="alert">{notice}<button type="button" className="link-btn" onClick={() => setNotice(null)}>知道了</button></div>}
        <div className="role-switch" role="radiogroup" aria-label="登入身分">
          {[['student', '🎓 學生'], ['teacher', '👩‍🏫 教師']].map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={role === v} className={`role-opt${role === v ? ' active' : ''}`} onClick={() => setRole(v)}>{l}</button>
          ))}
        </div>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <form className="stack" onSubmit={submit}>
          <Field label="Email" required>
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
          </Field>
          <Field label="密碼" required>
            <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </Field>
          <div className="row between">
            <button type="button" className="link-btn" onClick={() => setForgot(true)}>忘記密碼？</button>
            {role === 'student' && <Link to="/register" className="link-btn">還沒有帳號？註冊</Link>}
          </div>
          <button className="btn btn-primary btn-block btn-lg" disabled={busy}>{busy ? '登入中…' : `以${role === 'student' ? '學生' : '教師'}身分登入`}</button>
        </form>
        {meta?.features?.demoAccounts && (
          <div className="demo-box">
            <div className="small strong">示範帳號</div>
            <button type="button" className="link-btn" onClick={() => { setEmail(DEMO[role].email); setPassword(DEMO[role].password); }}>
              帶入示範{role === 'student' ? '學生' : '教師'}帳號
            </button>
          </div>
        )}
        <p className="muted small center">教師帳號由管理員建立。管理員請由 <Link to="/admin">管理員入口</Link> 登入。</p>
      </div>
      <ForgotPasswordModal open={forgot} initialEmail={email} onClose={(em) => { setForgot(false); if (em) setEmail(em); }} />
    </div>
  );
}
