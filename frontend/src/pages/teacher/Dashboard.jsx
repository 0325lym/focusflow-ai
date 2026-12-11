import { Link } from 'react-router-dom';
import { get } from '../../api';
import { useAuth } from '../../auth';
import { PageHeader, useAsync, Loading, ErrorBox, StatCard, Badge, ProgressBar, fmtRelative, STAGE_LABEL, Empty, useInterval } from '../../ui';

export default function TeacherDashboard() {
  const { user } = useAuth();
  const { data, error, loading, reload } = useAsync(() => get('/stats/teacher'), []);
  const busy = data?.recentVideos?.some((v) => v.status === 'queued' || v.status === 'processing');
  useInterval(() => reload({ silent: true }), 4000, !!busy);
  const maxCited = Math.max(1, ...(data?.mostCited || []).map((m) => m.count));
  return (
    <div className="page">
      <PageHeader title={`${user.name}，您好`} subtitle="掌握課程影片處理狀態與學生提問情形"
        actions={<Link to="/teacher/upload" className="btn btn-primary">⬆️ 上傳影片</Link>} />
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : data && (
        <>
          <div className="stat-grid">
            <StatCard label="授課課程" value={data.cards.courses} icon="📚" />
            <StatCard label="課程影片" value={data.cards.videos} icon="🎞️" tone="violet" />
            <StatCard label="可檢索片段" value={data.cards.segments} icon="🧩" tone="green" hint="影片切段後建立向量索引的數量" />
            <StatCard label="學生提問" value={data.cards.studentQuestions} icon="💬" tone="amber" />
          </div>
          <div className="grid-2">
            <div className="card">
              <div className="card-head"><h2>最近上傳的影片</h2><Link to="/teacher/courses" className="link-btn">管理 →</Link></div>
              {!data.recentVideos.length ? <div className="muted">還沒有影片</div> : (
                <ul className="simple-list">
                  {data.recentVideos.map((v) => (
                    <li key={v._id} className="row between">
                      <span><span className="strong">{v.title}</span><br /><span className="muted small">{v.courseTitle}・{fmtRelative(v.createdAt)}</span></span>
                      <span>
                        {v.status === 'completed' && <Badge tone="green">完成・{v.segmentCount} 段</Badge>}
                        {v.status === 'failed' && <Badge tone="red">失敗</Badge>}
                        {v.status === 'queued' && <Badge tone="amber">排隊中</Badge>}
                        {v.status === 'processing' && <Badge tone="blue">{STAGE_LABEL[v.stage] || '處理中'}</Badge>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="card">
              <h2>最常被引用的影片</h2>
              <p className="muted small">AI 回答時引用次數最多的影片，代表學生最常在這裡卡關。點影片名稱可以看到它的提問熱區</p>
              {!data.mostCited.length ? <div className="muted">目前還沒有引用紀錄</div> : (
                <div className="bars">
                  {data.mostCited.map((m) => (
                    <div key={m.videoId} className="bar-row">
                      {m.available && m.courseId
                        ? <Link className="bar-label link" title={`預覽：${m.title}`} to={`/teacher/courses/${m.courseId}/preview?video=${m.videoId}`}>{m.title}</Link>
                        : <span className="bar-label" title={m.title}>{m.title}{!m.available && '（已下架）'}</span>}
                      <span className="bar-track"><span className="bar-fill" style={{ width: `${(m.count / maxCited) * 100}%` }} /></span>
                      <span className="bar-val">{m.count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="card">
            <h2>課程概況</h2>
            {!data.courseOverview.length ? <Empty icon="📚" title="尚未建立課程"><Link to="/teacher/courses">建立第一門課程</Link></Empty> : (
              <table className="table">
                <thead><tr><th>課程</th><th>狀態</th><th>修課學生</th><th>平均進度</th><th>學生提問</th><th>課程未涵蓋</th></tr></thead>
                <tbody>
                  {data.courseOverview.map((c) => (
                    <tr key={c.courseId}>
                      <td className="strong">{c.title}</td>
                      <td>{c.status === 'published' ? <Badge tone="green">已發布</Badge> : <Badge>草稿</Badge>}</td>
                      <td>{c.students}</td>
                      <td style={{ minWidth: 140 }}><div className="row gap-sm"><ProgressBar value={c.avgProgress} /><span className="small">{c.avgProgress}%</span></div></td>
                      <td>{c.questions}</td>
                      <td>{c.noMatch ? <Badge tone="amber">{c.noMatch}</Badge> : 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="card">
            <h2>課程沒講到的問題</h2>
            <p className="muted small">AI 在課程影片中找不到依據的學生提問，可作為補充教材或下次上課的參考</p>
            {!data.unanswered.length ? <div className="muted">太好了，目前沒有找不到答案的問題</div> : (
              <ul className="simple-list">
                {data.unanswered.map((q, i) => (
                  <li key={i} className="row between"><span>「{q.question}」</span><span className="muted small">{q.courseTitle}・{fmtRelative(q.createdAt)}</span></li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
