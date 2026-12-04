import { Link } from 'react-router-dom';
import { get } from '../../api';
import { ROLE_LABEL } from '../../auth';
import { PageHeader, useAsync, Loading, ErrorBox, StatCard, Badge, ProgressBar, fmtRelative } from '../../ui';

export const SERVICE_TONE = { ok: ['green', '正常'], local: ['blue', '本機模式'], degraded: ['amber', '降級'], down: ['red', '異常'], disabled: ['gray', '未啟用'] };

export function ServiceList({ services }) {
  return (
    <ul className="service-list">
      {services.map((s) => (
        <li key={s.key}>
          <span className={`dot dot-${SERVICE_TONE[s.status]?.[0] || 'gray'}`} aria-hidden="true" />
          <span className="strong">{s.name}</span>
          <Badge tone={SERVICE_TONE[s.status]?.[0]}>{SERVICE_TONE[s.status]?.[1] || s.status}</Badge>
          <span className="muted small service-detail">{s.detail}</span>
        </li>
      ))}
    </ul>
  );
}

export default function AdminOverview() {
  const { data, error, loading, reload } = useAsync(() => get('/admin/overview'), []);
  return (
    <div className="page">
      <PageHeader title="系統總覽" subtitle="全站使用者、內容與服務狀態"
        actions={<button type="button" className="btn btn-sm" onClick={() => reload()}>↻ 重新整理</button>} />
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : data && (
        <>
          <div className="stat-grid">
            <StatCard label="使用者" value={data.cards.users} icon="👥" hint={Object.entries(data.cards.byRole).map(([k, v]) => `${ROLE_LABEL[k]} ${v}`).join('・')} />
            <StatCard label="課程" value={data.cards.courses} icon="📚" tone="violet" />
            <StatCard label="影片／片段" value={`${data.cards.videos}／${data.cards.segments}`} icon="🎞️" tone="green" />
            <StatCard label="累計提問" value={data.cards.questions} icon="💬" tone="amber" />
          </div>
          <div className="grid-2">
            <div className="card">
              <div className="card-head"><h2>服務狀態</h2><Link className="link-btn" to="/admin/stats">詳細 →</Link></div>
              <ServiceList services={data.services} />
            </div>
            <div className="card stack">
              <h2>使用者分佈</h2>
              {Object.entries(data.distribution.byRole).map(([k, v]) => (
                <div key={k}>
                  <div className="row between small"><span>{ROLE_LABEL[k]}</span><span>{v} 人</span></div>
                  <ProgressBar value={(v / Math.max(1, data.cards.users)) * 100} />
                </div>
              ))}
              <div>
                <div className="row between small"><span>學生 LINE 綁定率</span><span>{data.distribution.lineBindRate}%（{data.distribution.lineBound} 人）</span></div>
                <ProgressBar value={data.distribution.lineBindRate} tone="green" />
              </div>
              <div className="row between">
                <span>待處理問題回報</span>
                <Link to="/admin/feedback?status=open">{data.feedbackOpen ? <Badge tone="amber">{data.feedbackOpen} 件</Badge> : <Badge tone="green">0 件</Badge>}</Link>
              </div>
            </div>
          </div>
          <div className="card">
            <div className="card-head"><h2>最近活動</h2><Link className="link-btn" to="/admin/stats">完整紀錄 →</Link></div>
            <table className="table">
              <thead><tr><th>時間</th><th>事件</th><th>使用者</th><th>課程</th></tr></thead>
              <tbody>
                {data.recentEvents.map((e) => (
                  <tr key={e._id}>
                    <td className="muted small nowrap">{fmtRelative(e.createdAt)}</td>
                    <td><Badge>{e.typeLabel}</Badge></td>
                    <td>{e.userName || '—'} {e.userRole && <span className="muted small">（{ROLE_LABEL[e.userRole]}）</span>}</td>
                    <td className="small">{e.courseTitle || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
