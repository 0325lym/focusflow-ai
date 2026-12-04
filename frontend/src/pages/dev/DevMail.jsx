/** 開發信箱：未設定 SMTP 時，系統寄出的信件（例如忘記密碼驗證碼）存放在這裡 */
import { Link } from 'react-router-dom';
import { get, del } from '../../api';
import { useAsync, useInterval, useDocumentTitle, Loading, ErrorBox, Empty, fmtDateTime } from '../../ui';

export default function DevMail() {
  useDocumentTitle('開發信箱');
  const mails = useAsync(() => get('/dev/mail'), []);
  useInterval(() => mails.reload({ silent: true }), 5000);
  const clear = async () => { await del('/dev/mail').catch(() => {}); mails.reload(); };
  return (
    <div className="dev-page">
      <header className="dev-head">
        <div>
          <h1>✉️ 開發信箱</h1>
          <p className="muted small">本機未設定 SMTP 時，系統寄出的信件會存放在這裡（每 5 秒自動更新）。正式環境請設定 SMTP_HOST 等參數。</p>
        </div>
        <div className="row gap-sm">
          <button type="button" className="btn btn-sm" onClick={clear}>清空信箱</button>
          <Link to="/" className="btn btn-sm">回到 FocusFlow</Link>
        </div>
      </header>
      <ErrorBox error={mails.error} onRetry={mails.reload} />
      {mails.loading && !mails.data ? <Loading /> : !mails.data?.length ? <Empty icon="📭" title="信箱是空的">在登入頁按「忘記密碼？」寄送驗證碼後，信件會出現在這裡。</Empty> : (
        <div className="stack">
          {mails.data.map((m) => (
            <article key={m._id} className="card mail">
              <div className="row between wrap">
                <span className="strong">{m.subject}</span>
                <span className="muted small">{fmtDateTime(m.createdAt)}</span>
              </div>
              <div className="muted small">收件者：{m.to}</div>
              <pre className="mail-body">{m.text}</pre>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
