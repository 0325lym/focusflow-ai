import { useState } from 'react';
import { get, post } from '../../api';
import { Badge, Spinner, useToast } from '../../ui';

/** 管理員：檢查真的 LINE Bot 的設定，並設定／測試 Webhook 網址 */
export default function LineCheck() {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [checking, setChecking] = useState(false);
  const [endpoint, setEndpoint] = useState('');
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);

  const check = async () => {
    setChecking(true);
    try { setData(await get('/admin/line/check')); } catch (e) { toast.error(e); } finally { setChecking(false); }
  };
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setResult(null);
    try {
      const r = await post('/admin/line/webhook', { endpoint });
      setResult(r);
      await check();
    } catch (err) { toast.error(err); } finally { setSaving(false); }
  };

  return (
    <div className="card stack">
      <div className="card-head">
        <h2>LINE 連線</h2>
        <button type="button" className="btn btn-sm" onClick={check} disabled={checking}>{checking ? <><Spinner small /> 檢查中…</> : '檢查 LINE 連線'}</button>
      </div>
      {!data && <p className="muted small">檢查 Bot 資訊、Webhook 網址與常見設定問題。只有設定了 LINE_CHANNEL_ACCESS_TOKEN 才會連到 LINE。</p>}
      {data?.mode === 'simulator' && (
        <p className="small"><Badge tone="amber">模擬器模式</Badge>　尚未設定 LINE_CHANNEL_ACCESS_TOKEN，LINE 訊息只會出現在開發用的 LINE 模擬器。要接真的 LINE，請依 README「真的 LINE Bot」一節設定。</p>
      )}
      {data?.mode === 'live' && (
        <>
          <div className="kv-grid">
            <div><span className="muted">狀態</span> {data.ok ? <Badge tone="green">設定正常</Badge> : <Badge tone="red">需要處理</Badge>}</div>
            <div><span className="muted">Bot</span> {data.bot ? `${data.bot.displayName}（${data.bot.basicId}）` : '—'}</div>
            <div><span className="muted">Webhook</span> {data.webhook?.endpoint || '未設定'} {data.webhook ? (data.webhook.active ? <Badge tone="green">已啟用</Badge> : <Badge tone="red">未啟用</Badge>) : null}</div>
          </div>
          {data.problems.length > 0 && <ul className="eval-list error-text small">{data.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <form className="row gap-sm" onSubmit={save}>
            <input className="input" style={{ flex: 1 }} value={endpoint} onChange={(e) => setEndpoint(e.target.value)}
              placeholder={`https://….trycloudflare.com${data.webhookPath}`} aria-label="Webhook 網址" />
            <button type="submit" className="btn btn-primary btn-sm" disabled={saving || !endpoint}>{saving ? <><Spinner small /> 設定中…</> : '設定並測試'}</button>
          </form>
          <p className="muted small">執行 npm run line:tunnel 會自動設定，不需要手動填。</p>
          {result && (
            <p className="small">LINE 連線測試：{result.test?.success ? <Badge tone="green">成功</Badge> : <Badge tone="red">失敗</Badge>} <span className="muted">{result.test?.reason || ''} {result.test?.detail || ''}</span></p>
          )}
        </>
      )}
    </div>
  );
}
