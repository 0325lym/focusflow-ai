import { useEffect, useState } from 'react';
import { get, post, qs } from '../../api';
import { ROLE_LABEL } from '../../auth';
import { PageHeader, useAsync, Loading, ErrorBox, StatCard, Badge, ProgressBar, fmtDateTime, useToast, useConfirm, Spinner } from '../../ui';
import { ServiceList } from './Overview';
import LineCheck from './LineCheck';

const EVENT_TYPES = {
  login: '登入', register: '註冊', ask: '提問', video_open: '開啟影片', video_complete: '完成觀看', short_view: '觀看短片',
  line_bind: 'LINE 綁定', line_unbind: 'LINE 解除綁定', password_reset: '重設密碼', announcement: '系統公告', qa_scope_empty: '問答範圍無片段',
};

function metaText(e) {
  const m = e.meta || {};
  if (e.type === 'ask') return `${m.channel === 'line' ? 'LINE' : '網頁'}・${m.status === 'answered' ? '已回答' : m.status === 'no_match' ? '未涵蓋' : m.status || ''}${m.faqHit ? '・FAQ' : ''}`;
  if (e.type === 'login') return m.portal === 'admin' ? '管理員入口' : '';
  if (e.type === 'announcement') return `${m.title || ''}（${m.recipients ?? 0} 人）`;
  return '';
}

export default function AdminStats() {
  const toast = useToast();
  const confirm = useConfirm();
  const stats = useAsync(() => get('/admin/stats'), []);
  const status = useAsync(() => get('/admin/system-status'), []);
  const [type, setType] = useState('');
  const [events, setEvents] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [loadingEv, setLoadingEv] = useState(false);
  const [reembedding, setReembedding] = useState(false);

  const loadEvents = async (reset = true) => {
    setLoadingEv(true);
    try {
      const d = await get(`/admin/events${qs({ type, before: reset ? null : cursor, limit: 30 })}`);
      setEvents((xs) => (reset ? d.items : [...(xs || []), ...d.items]));
      setCursor(d.hasMore ? d.nextBefore : null);
    } catch (e) { toast.error(e); } finally { setLoadingEv(false); }
  };
  // 篩選變更時重新載入
  useEffect(() => { loadEvents(true); }, [type]); // eslint-disable-line react-hooks/exhaustive-deps

  const reembed = async () => {
    const ok = await confirm({ title: '重新產生向量', message: '依目前的向量模型重新產生所有「向量契約不一致」的片段向量，並清除全站 FAQ 快取。切換向量模型（例如啟用 Gemini）後需要執行一次。確定執行？', confirmText: '開始執行' });
    if (!ok) return;
    setReembedding(true);
    try {
      const r = await post('/admin/reembed');
      toast.success(`完成：重新產生 ${r.reembedded} 個片段向量，清除 ${r.faqCleared} 筆 FAQ（${r.contract.model}／${r.contract.dims} 維）`);
      status.reload({ silent: true });
    } catch (e) { toast.error(e); } finally { setReembedding(false); }
  };

  const s = stats.data;
  const maxDaily = Math.max(1, ...(s?.daily || []).map((d) => d.asks));
  const answerRate = s ? Math.round((s.qa.answered / Math.max(1, s.qa.answered + s.qa.noMatch + s.qa.failed)) * 100) : 0;

  return (
    <div className="page">
      <PageHeader title="使用統計" subtitle="本月（台北時間）使用量、問答品質、服務狀態與操作紀錄" />
      <ErrorBox error={stats.error} onRetry={stats.reload} />
      {stats.loading ? <Loading /> : s && (
        <>
          <div className="stat-grid">
            <StatCard label="本月登入" value={s.cards.logins} icon="🔑" />
            <StatCard label="本月影片開啟" value={s.cards.videoOpens} icon="▶️" tone="violet" />
            <StatCard label="本月提問" value={s.cards.asks} icon="💬" tone="amber" />
            <StatCard label="本月短片觀看" value={s.cards.shortViews} icon="🎬" tone="green" />
          </div>
          <div className="grid-2">
            <div className="card">
              <h2>近 14 天每日提問</h2>
              <div className="col-chart" role="img" aria-label="近 14 天每日提問數長條圖">
                {s.daily.map((d, i) => (
                  <div key={d.date} className="col" title={`${d.date}：${d.asks} 次`}>
                    <span className="col-val">{d.asks || ''}</span>
                    <span className="col-bar" style={{ height: `${(d.asks / maxDaily) * 100}%` }} />
                    <span className="col-label">{i % 2 === (s.daily.length - 1) % 2 ? d.date.slice(5).replace('-', '/') : ' '}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="card stack">
              <h2>本月問答品質</h2>
              <div className="kv-grid">
                <span>有依據回答</span><span>{s.qa.answered}（{answerRate}%）</span>
                <span>課程未涵蓋</span><span>{s.qa.noMatch}</span>
                <span>回答失敗</span><span>{s.qa.failed}</span>
                <span>FAQ 快取命中</span><span>{s.qa.faqHits}</span>
                <span>管道</span><span>網頁 {s.qa.web}・LINE {s.qa.line}</span>
              </div>
              <div>
                <div className="row between small"><span>本月 Token 用量</span><span>{s.qa.tokens.toLocaleString()} / {s.qa.tokenQuota.toLocaleString()}</span></div>
                <ProgressBar value={(s.qa.tokens / Math.max(1, s.qa.tokenQuota)) * 100} tone={s.qa.tokens > s.qa.tokenQuota * 0.9 ? 'red' : 'brand'} label="Token 用量" />
              </div>
            </div>
          </div>
        </>
      )}
      <div className="card stack">
        <div className="card-head">
          <h2>服務狀態</h2>
          <div className="row gap-sm">
            <button type="button" className="btn btn-sm" onClick={() => status.reload()}>↻ 重新檢查</button>
            <button type="button" className="btn btn-sm" onClick={reembed} disabled={reembedding}>{reembedding ? <><Spinner small /> 執行中…</> : '重新產生向量'}</button>
          </div>
        </div>
        <ErrorBox error={status.error} onRetry={status.reload} />
        {status.loading ? <Loading /> : status.data && <ServiceList services={status.data} />}
      </div>
      <LineCheck />
      <div className="card stack">
        <div className="card-head">
          <h2>操作紀錄</h2>
          <select className="input input-sm" style={{ width: 180 }} value={type} onChange={(e) => setType(e.target.value)} aria-label="事件類型">
            <option value="">全部事件</option>
            {Object.entries(EVENT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        {!events ? <Loading /> : !events.length ? <div className="muted">沒有紀錄</div> : (
          <div className="table-wrap">
            <table className="table compact">
              <thead><tr><th>時間</th><th>事件</th><th>使用者</th><th>課程</th><th>內容</th></tr></thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e._id}>
                    <td className="muted small nowrap">{fmtDateTime(e.createdAt)}</td>
                    <td><Badge>{e.typeLabel}</Badge></td>
                    <td className="small">{e.userName || '—'} {e.userRole && <span className="muted">（{ROLE_LABEL[e.userRole]}）</span>}</td>
                    <td className="small">{e.courseTitle || '—'}</td>
                    <td className="small muted">{metaText(e)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {cursor && <div className="center"><button type="button" className="btn btn-sm" onClick={() => loadEvents(false)} disabled={loadingEv}>{loadingEv ? <Spinner small /> : '載入更多'}</button></div>}
      </div>
    </div>
  );
}
