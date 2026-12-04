import { Link } from 'react-router-dom';
import { get } from '../../api';
import { useAuth } from '../../auth';
import { PageHeader, useAsync, Loading, ErrorBox, StatCard, ProgressBar, Badge, fmtRelative, Empty } from '../../ui';

const STATUS = { answered: ['blue', '已回答'], no_match: ['amber', '課程未涵蓋'], failed: ['red', '失敗'] };

export default function StudentDashboard() {
  const { user } = useAuth();
  const { data, error, loading, reload } = useAsync(() => get('/stats/student'), []);
  return (
    <div className="page">
      <PageHeader title={`嗨，${user.name}！`} subtitle="今天也一起把卡住的地方弄懂吧" />
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : data && (
        <>
          <div className="stat-grid">
            <StatCard label="本週提問" value={data.cards.weeklyAsks} icon="💬" hint="週一起算（台北時間）" />
            <StatCard label="平均學習進度" value={`${data.cards.avgProgress}%`} icon="📈" tone="green" />
            <StatCard label="累計提問" value={data.cards.totalAsks} icon="🧠" tone="violet" />
            <StatCard label="回答命中率" value={data.cards.hitRate === null ? '—' : `${data.cards.hitRate}%`} icon="🎯" tone="amber" hint="有找到課程內容回答的比例" />
          </div>
          <div className="grid-2-1">
            <div className="card">
              <div className="card-head"><h2>課程進度</h2><Link to="/student/courses" className="link-btn">全部課程 →</Link></div>
              {!data.courseProgress.length ? <Empty icon="📚" title="還沒有加入任何課程">請老師把你的 Email 加入課程名單。</Empty> : (
                <div className="stack">
                  {data.courseProgress.map((c) => (
                    <Link key={c.courseId} to={`/student/courses/${c.courseId}`} className="progress-row">
                      <div className="row between"><span className="strong">{c.title}</span><span className="muted small">{c.watched}/{c.total} 支影片・{c.progress}%</span></div>
                      <ProgressBar value={c.progress} label={`${c.title} 進度`} />
                    </Link>
                  ))}
                </div>
              )}
            </div>
            <div className="stack">
              <div className="card">
                <h2>今日提問額度</h2>
                {data.quota.limit === null ? <p className="big strong">不限次數</p> : (
                  <>
                    <p><span className="big strong">{data.quota.remaining}</span><span className="muted"> / {data.quota.limit} 次</span></p>
                    <ProgressBar value={(data.quota.used / data.quota.limit) * 100} tone={data.quota.remaining === 0 ? 'red' : 'brand'} label="今日已使用" />
                    <p className="muted small">網頁與 LINE 合併計算，每天 00:00（台北時間）重置。每題最多 {data.quota.maxQuestionLength} 字。</p>
                  </>
                )}
              </div>
              <div className="card">
                <h2>LINE 助教</h2>
                {data.lineBound ? (
                  <p><Badge tone="green">已綁定</Badge> 在 LINE 輸入「切換課程」即可選擇要問的課。</p>
                ) : (
                  <>
                    <p className="muted">綁定 LINE 後，在手機上也能隨時提問。</p>
                    <Link to="/student/line" className="btn btn-sm btn-primary">前往綁定</Link>
                  </>
                )}
              </div>
            </div>
          </div>
          <div className="card">
            <h2>最近的提問</h2>
            {!data.recentQuestions.length ? <div className="muted">還沒有提問紀錄，進入課程試著問問 AI 助教吧！</div> : (
              <table className="table">
                <thead><tr><th>問題</th><th>課程</th><th>管道</th><th>狀態</th><th>時間</th></tr></thead>
                <tbody>
                  {data.recentQuestions.map((q) => (
                    <tr key={q._id}>
                      <td>{q.question}</td>
                      <td><Link to={`/student/courses/${q.courseId}`}>{q.courseTitle}</Link></td>
                      <td><Badge tone={q.channel === 'line' ? 'green' : 'gray'}>{q.channel === 'line' ? 'LINE' : '網頁'}</Badge></td>
                      <td><Badge tone={STATUS[q.status]?.[0]}>{STATUS[q.status]?.[1] || q.status}</Badge></td>
                      <td className="muted nowrap">{fmtRelative(q.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
