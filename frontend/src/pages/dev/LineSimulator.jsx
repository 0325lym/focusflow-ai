/**
 * LINE 模擬器（開發工具）：以 Channel Secret 簽章後打到本機 webhook（走完整驗簽流程），
 * 再從 outbox 讀回 Bot 的回覆。未設定 LINE Access Token 時用來測試綁定、切換課程、提問。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get, post, del, qs } from '../../api';
import { useDocumentTitle, fmtDateTime, Spinner } from '../../ui';

const USER_KEY = 'focusflow.devLineUser';
const randomId = () => `Usim${Math.random().toString(36).slice(2, 12)}`;
const sentKey = (u) => `focusflow.devLineSent.${u}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function Linkified({ text }) {
  const parts = String(text).split(/(https?:\/\/[^\s]+)/g);
  return parts.map((p, i) => (/^https?:\/\//.test(p)
    ? <a key={i} href={p.replace(/^https?:\/\/(localhost|127\.0\.0\.1):\d+/, '')} target="_blank" rel="noreferrer">{p}</a>
    : <span key={i}>{p}</span>));
}

function BotMessage({ m, onPostback, disabled }) {
  if (m.type === 'text') return <div className="line-bubble bot"><Linkified text={m.text} /></div>;
  if (m.type === 'template' && m.template?.type === 'buttons') {
    return (
      <div className="line-card">
        {m.template.title && <div className="strong">{m.template.title}</div>}
        <div className="small">{m.template.text}</div>
        {m.template.actions.map((a, i) => (
          <button key={i} type="button" className="line-action" disabled={disabled}
            onClick={() => (a.type === 'postback' ? onPostback(a) : a.type === 'uri' ? window.open(a.uri, '_blank') : onPostback({ data: '', displayText: a.text, text: a.text }))}>
            {a.label}
          </button>
        ))}
      </div>
    );
  }
  return <div className="line-bubble bot mono small">{JSON.stringify(m)}</div>;
}

export default function LineSimulator() {
  useDocumentTitle('LINE 模擬器');
  const [params] = useSearchParams();
  const [userId, setUserId] = useState(() => localStorage.getItem(USER_KEY) || randomId());
  const [idInput, setIdInput] = useState(userId);
  const [outbox, setOutbox] = useState([]);
  const [sent, setSent] = useState([]);
  const [text, setText] = useState(params.get('text') || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [bound, setBound] = useState([]);
  const listRef = useRef(null);

  useEffect(() => { localStorage.setItem(USER_KEY, userId); setIdInput(userId); }, [userId]);

  const loadOutbox = useCallback(async () => {
    const items = await get(`/dev/line/outbox${qs({ lineUserId: userId })}`);
    setOutbox(items);
    return items;
  }, [userId]);

  useEffect(() => {
    setError('');
    try { setSent(JSON.parse(localStorage.getItem(sentKey(userId)) || '[]')); } catch { setSent([]); }
    loadOutbox().catch((e) => setError(e.message));
    get('/dev/line/users').then(setBound).catch(() => {});
  }, [userId, loadOutbox]);

  useEffect(() => { localStorage.setItem(sentKey(userId), JSON.stringify(sent.slice(-100))); }, [sent, userId]);
  useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight; }, [outbox, sent, busy]);

  const send = async (payload, display) => {
    setBusy(true);
    setError('');
    const now = new Date().toISOString();
    if (display) setSent((s) => [...s, { id: `${now}-${Math.random()}`, text: display, createdAt: now }]);
    try {
      const r = await post('/dev/line/send', { lineUserId: userId, ...payload });
      // 等待 webhook 非同步處理完成（回答生成可能需要數秒）
      for (let i = 0; i < 40; i += 1) {
        const items = await loadOutbox();
        if (items.some((m) => m.replyToken === r.replyToken)) break;
        await sleep(i < 10 ? 300 : 700);
      }
      get('/dev/line/users').then(setBound).catch(() => {});
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const submit = (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText('');
    send({ text: t }, t);
  };

  const clearAll = async () => {
    await del(`/dev/line/outbox${qs({ lineUserId: userId })}`).catch(() => {});
    setSent([]);
    setOutbox([]);
  };

  const timeline = [
    ...sent.map((s) => ({ kind: 'me', at: s.createdAt, key: s.id, text: s.text })),
    ...outbox.map((o) => ({ kind: 'bot', at: o.createdAt, key: o._id, messages: o.messages })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.kind === 'me' ? -1 : 1));
  const myBinding = bound.find((b) => b.lineUserId === userId);

  return (
    <div className="dev-page">
      <header className="dev-head">
        <div>
          <h1>📱 LINE 模擬器</h1>
          <p className="muted small">訊息會以 Channel Secret 簽章後送到 <code>/api/v1/line/webhook</code>，與真實 LINE 平台走相同的驗簽與處理流程。</p>
        </div>
        <Link to="/" className="btn btn-sm">回到 FocusFlow</Link>
      </header>
      <div className="dev-grid">
        <div className="phone">
          <div className="phone-head">
            <span className="strong">FocusFlow 課程助教</span>
            <span className="small">{myBinding ? `已綁定：${myBinding.name}` : '尚未綁定'}</span>
          </div>
          <div className="phone-body" ref={listRef}>
            {!timeline.length && <div className="muted small center pad">先按「加入好友」，再到網頁取得綁定碼並傳送「綁定 XXXXXX」。</div>}
            {timeline.map((it) => (it.kind === 'me'
              ? <div key={it.key} className="line-row me"><div className="line-bubble me">{it.text}</div></div>
              : (
                <div key={it.key} className="line-row">
                  <div className="line-avatar" aria-hidden="true">F</div>
                  <div className="stack-xs">
                    {it.messages.map((m, i) => (
                      <BotMessage key={i} m={m} disabled={busy}
                        onPostback={(a) => (a.data ? send({ postbackData: a.data }, a.displayText || a.label) : send({ text: a.text }, a.text))} />
                    ))}
                    <span className="line-time">{fmtDateTime(it.at)}</span>
                  </div>
                </div>
              )))}
            {busy && <div className="line-row"><div className="line-avatar" aria-hidden="true">F</div><div className="line-bubble bot"><Spinner small /></div></div>}
          </div>
          <div className="phone-quick">
            <button type="button" className="chip" disabled={busy} onClick={() => send({ type: 'follow' }, '（加入好友）')}>加入好友</button>
            <button type="button" className="chip" disabled={busy} onClick={() => send({ text: '切換課程' }, '切換課程')}>切換課程</button>
            <button type="button" className="chip" disabled={busy} onClick={() => send({ text: '說明' }, '說明')}>說明</button>
          </div>
          <form className="phone-input" onSubmit={submit}>
            <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="輸入訊息…" aria-label="訊息" />
            <button className="btn btn-line" disabled={busy || !text.trim()}>傳送</button>
          </form>
          {error && <div className="alert alert-error compact">{error}</div>}
        </div>
        <div className="stack">
          <div className="card stack">
            <h2>模擬的 LINE 使用者</h2>
            <form className="row gap-sm" onSubmit={(e) => { e.preventDefault(); if (/^U[a-zA-Z0-9_-]{3,40}$/.test(idInput)) setUserId(idInput); else setError('LINE 使用者 ID 須以 U 開頭（4～41 字元）'); }}>
              <input className="input mono" value={idInput} onChange={(e) => setIdInput(e.target.value)} aria-label="LINE 使用者 ID" />
              <button className="btn btn-sm">切換</button>
              <button type="button" className="btn btn-sm" onClick={() => setUserId(randomId())}>新使用者</button>
            </form>
            <button type="button" className="link-btn" onClick={clearAll}>清除此使用者的對話紀錄</button>
          </div>
          <div className="card stack">
            <h2>已綁定的 LINE 帳號</h2>
            {!bound.length ? <div className="muted small">目前沒有學生綁定 LINE</div> : (
              <ul className="simple-list">
                {bound.map((b) => (
                  <li key={b.lineUserId} className="row between">
                    <span>{b.name}<br /><span className="muted small mono">{b.lineUserId}</span></span>
                    <button type="button" className="btn btn-xs" onClick={() => setUserId(b.lineUserId)} disabled={b.lineUserId === userId}>{b.lineUserId === userId ? '使用中' : '切換'}</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="card stack small">
            <h2>測試步驟</h2>
            <ol className="steps">
              <li>以學生登入網頁，到「LINE 提問」或課程頁「LINE 詢問助教」取得綁定碼</li>
              <li>在左側傳送「綁定 XXXXXX」（從課程 QR 取得的碼會同時選好課程）</li>
              <li>輸入「切換課程」，點選按鈕選擇課程</li>
              <li>直接輸入問題；回答中的連結可開啟網站並跳到影片時間點</li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}
