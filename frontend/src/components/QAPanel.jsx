/**
 * AI 課程問答（UC-04）：多輪對話、引用片段卡（可用鍵盤操作跳轉）、失敗重試、每日提問額度。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { get, post, qs } from '../api';
import { fmtSec, fmtRelative, charLen, Spinner, useToast } from '../ui';
import TracePanel from './TracePanel';

// 課程還沒有熱門題目時才用
const SUGGESTIONS = ['這堂課的重點是什麼？', '可以舉個例子說明嗎？', '這個名詞是什麼意思？'];

function renderAnswer(text, sources, onCite) {
  // 將 [1]、[2] 引用標記轉成可點擊的上標按鈕
  const parts = String(text || '').split(/(\[\d+\])/g);
  return parts.map((p, i) => {
    const m = p.match(/^\[(\d+)\]$/);
    if (m) {
      const idx = Number(m[1]) - 1;
      const s = sources?.[idx];
      if (!s) return <sup key={i}>{p}</sup>;
      return (
        <button key={i} type="button" className="cite" onClick={() => onCite(s)} aria-label={`引用 ${m[1]}：${s.videoTitle} ${fmtSec(s.startSec)}`}>
          {m[1]}
        </button>
      );
    }
    return <span key={i}>{p}</span>;
  });
}

function SourceCard({ s, i, playable, onJump }) {
  const disabled = !s.available || !playable;
  return (
    <button type="button" className={`source-card${disabled ? ' disabled' : ''}`} disabled={disabled}
      onClick={() => onJump(s)} title={disabled ? '此片段的影片已下架或已不在本課程' : `跳到 ${fmtSec(s.startSec)}`}>
      <span className="source-no">{i + 1}</span>
      <span className="source-main">
        <span className="source-title">{s.videoTitle}</span>
        <span className="source-time">{disabled ? '內容已下架' : `▶ ${fmtSec(s.startSec)} – ${fmtSec(s.endSec)}`}</span>
        {s.text && <span className="source-text">{s.text}</span>}
      </span>
    </button>
  );
}

export default function QAPanel({ courseId, courseVideoIds, onJump, onAnswered, suggestions, maxLen = 50 }) {
  const toast = useToast();
  const [convs, setConvs] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [quota, setQuota] = useState(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef(null);
  const playable = useCallback((s) => courseVideoIds.includes(s.videoId), [courseVideoIds]);

  const loadConvs = useCallback(async () => {
    const list = await get(`/conversations${qs({ courseId })}`);
    setConvs(list);
    return list;
  }, [courseId]);

  useEffect(() => {
    let alive = true;
    setActiveId(null); setMessages([]); setError('');
    loadConvs().then((list) => { if (alive && list[0]) setActiveId(list[0]._id); }).catch((e) => setError(e.message));
    get('/qa/quota').then((q) => alive && setQuota(q)).catch(() => {});
    return () => { alive = false; };
  }, [courseId, loadConvs]);

  useEffect(() => {
    if (!activeId) { setMessages([]); return; }
    let alive = true;
    setLoadingMsgs(true);
    get(`/conversations/${activeId}/messages`).then((d) => {
      if (!alive) return;
      setMessages(d.messages);
      setQuota(d.quota);
    }).catch((e) => setError(e.message)).finally(() => alive && setLoadingMsgs(false));
    return () => { alive = false; };
  }, [activeId]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  const applyResult = (r, replaceId) => {
    setMessages((ms) => {
      const out = ms.filter((m) => m._id !== replaceId && m._id !== r.userMessage?._id);
      if (r.userMessage) out.push(r.userMessage);
      if (r.assistantMessage) out.push(r.assistantMessage);
      return out;
    });
    if (r.quota) setQuota(r.quota);
    if (r.error) toast.error(`${r.error.message}（可按「重試」再送一次）`);
  };

  const send = async (text) => {
    const q = (text ?? input).trim();
    if (!q || sending) return;
    if (charLen(q) > maxLen) { setError(`問題最多 ${maxLen} 個字`); return; }
    setError('');
    setSending(true);
    const tempId = `tmp-${Date.now()}`;
    setMessages((ms) => [...ms, { _id: tempId, role: 'user', content: q, status: 'pending' }]);
    setInput('');
    try {
      let convId = activeId;
      if (!convId) {
        const c = await post('/conversations', { courseId });
        convId = c._id;
      }
      const r = await post(`/conversations/${convId}/messages`, { content: q });
      if (convId !== activeId) {
        // 新對話：先更新訊息再切換，避免重新載入覆蓋
        setActiveId(convId);
      }
      applyResult(r, tempId);
      if (r.assistantMessage) onAnswered?.();
      loadConvs().catch(() => {});
    } catch (err) {
      setMessages((ms) => ms.filter((m) => m._id !== tempId));
      setInput(q);
      setError(err.message);
      if (err.code === 'QA_DAILY_LIMIT' || err.status === 429) get('/qa/quota').then(setQuota).catch(() => {});
    } finally {
      setSending(false);
    }
  };

  const retry = async (m) => {
    setSending(true);
    setError('');
    setMessages((ms) => ms.map((x) => (x._id === m._id ? { ...x, status: 'retrying' } : x)));
    try {
      const r = await post(`/conversations/${activeId}/messages/${m._id}/retry`);
      applyResult(r, m._id);
      if (r.assistantMessage) onAnswered?.();
    } catch (err) {
      setMessages((ms) => ms.map((x) => (x._id === m._id ? { ...x, status: 'failed', error: err.message } : x)));
      setError(err.message);
    } finally {
      setSending(false);
    }
  };

  const newConv = () => { setActiveId(null); setMessages([]); setError(''); };
  const len = charLen(input);
  const noQuota = quota && quota.remaining === 0;

  return (
    <section className="qa-panel" aria-label="AI 課程助教">
      <div className="qa-head">
        <div>
          <div className="strong">🤖 AI 課程助教</div>
          <div className="muted small">只根據本課程影片內容回答，並附上影片時間點</div>
        </div>
        <button type="button" className="btn btn-sm" onClick={newConv} disabled={sending}>＋ 新對話</button>
      </div>
      {convs.length > 0 && (
        <select className="input input-sm" value={activeId || ''} onChange={(e) => setActiveId(e.target.value || null)} aria-label="切換對話">
          <option value="">（新對話）</option>
          {convs.map((c) => <option key={c._id} value={c._id}>{c.title}・{fmtRelative(c.updatedAt)}</option>)}
        </select>
      )}
      <div className="qa-list" ref={listRef}>
        {loadingMsgs && <div className="center pad"><Spinner /></div>}
        {!loadingMsgs && !messages.length && (
          <div className="qa-welcome">
            <p>看課時有不懂的地方嗎？直接問我吧！</p>
            <div className="chips">
              {(suggestions?.length ? suggestions : SUGGESTIONS).map((s) => <button key={s} type="button" className="chip" onClick={() => send(s)} disabled={sending || noQuota}>{s}</button>)}
            </div>
            <p className="muted small">追問時可以直接說「那…呢？」，我會參考前面的對話。</p>
          </div>
        )}
        {messages.map((m) => (
          m.role === 'user' ? (
            <div key={m._id} className={`msg msg-user${m.status === 'failed' ? ' failed' : ''}`}>
              <div className="bubble">{m.content}</div>
              {m.status === 'pending' && <div className="msg-meta"><Spinner small /> 送出中</div>}
              {m.status === 'retrying' && <div className="msg-meta"><Spinner small /> 重試中</div>}
              {m.status === 'failed' && (
                <div className="msg-meta error">
                  回答失敗：{m.error || '暫時無法回答'}
                  <button type="button" className="link-btn" onClick={() => retry(m)} disabled={sending}>重試</button>
                </div>
              )}
            </div>
          ) : (
            <div key={m._id} className={`msg msg-bot${m.questionStatus === 'no_match' ? ' no-match' : ''}`}>
              <div className="bubble">
                {m.faqHit && <span className="badge badge-blue">常見問題</span>}
                <div className="answer pre-wrap">{renderAnswer(m.content, m.sources, (s) => playable(s) && s.available && onJump(s))}</div>
                {m.questionStatus === 'no_match' && <div className="muted small">可以換個說法、問得更具體一點，或直接請教授課老師。</div>}
              </div>
              {m.sources?.length > 0 && (
                <div className="sources">
                  <div className="muted small">參考片段（點擊跳到影片時間點）</div>
                  {m.sources.map((s, i) => <SourceCard key={`${s.segmentId}-${i}`} s={s} i={i} playable={playable(s)} onJump={onJump} />)}
                </div>
              )}
              <TracePanel trace={m.trace} onJump={(c) => playable(c) && onJump(c)} />
            </div>
          )
        ))}
        {sending && !messages.some((m) => m.status === 'retrying') && (
          <div className="msg msg-bot"><div className="bubble typing"><span /><span /><span /></div></div>
        )}
      </div>
      {error && <div className="alert alert-error compact" role="alert">{error}</div>}
      <form className="qa-input" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea className="input" rows={2} value={input} placeholder={noQuota ? '今日提問次數已用完，明天再來吧！' : `輸入問題（最多 ${maxLen} 字），Enter 送出`}
          onChange={(e) => setInput(e.target.value)} disabled={noQuota}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
          aria-label="輸入問題" />
        <div className="qa-input-foot">
          <span className={`small ${len > maxLen ? 'text-danger' : 'muted'}`}>{len}/{maxLen}</span>
          <span className="muted small">
            {quota ? (quota.limit === null ? '提問次數不限' : `今日剩餘 ${quota.remaining}/${quota.limit} 次（網頁與 LINE 合併）`) : ''}
          </span>
          <button className="btn btn-primary btn-sm" disabled={sending || !input.trim() || len > maxLen || noQuota}>{sending ? '回答中…' : '送出'}</button>
        </div>
      </form>
    </section>
  );
}
