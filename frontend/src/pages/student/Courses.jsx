import { useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../../api';
import { PageHeader, useAsync, Loading, ErrorBox, Empty, ProgressBar } from '../../ui';
import LineQrModal from '../../components/LineQrModal';

export default function StudentCourses() {
  const { data, error, loading, reload } = useAsync(() => get('/courses'), []);
  const [qrCourse, setQrCourse] = useState(null);
  return (
    <div className="page">
      <PageHeader title="我的課程" subtitle="老師把你加入的課程都在這裡；只會顯示已發布的課程" />
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : !data?.length ? (
        <Empty icon="📚" title="目前沒有可觀看的課程">請確認授課老師已把你的 Email 加入課程名單，且課程已發布。</Empty>
      ) : (
        <div className="course-grid">
          {data.map((c) => (
            <div key={c._id} className="course-card">
              <div className="course-cover" aria-hidden="true">{c.title.slice(0, 2)}</div>
              <div className="course-body">
                <h3><Link to={`/student/courses/${c._id}`}>{c.title}</Link></h3>
                <div className="muted small">授課教師：{c.teacherName || '—'}・{c.completedVideoCount} 支影片</div>
                {c.description && <p className="course-desc">{c.description}</p>}
                <div className="row between small">
                  <span>學習進度</span>
                  <span className="strong">{c.progress}%（{c.watchedCount}/{c.completedVideoCount}）</span>
                </div>
                <ProgressBar value={c.progress} label={`${c.title} 學習進度`} />
                <div className="row gap-sm">
                  <Link className="btn btn-primary btn-sm" to={`/student/courses/${c._id}`}>進入課程</Link>
                  <button type="button" className="btn btn-sm" onClick={() => setQrCourse(c)}>💬 LINE 詢問助教</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <LineQrModal open={!!qrCourse} course={qrCourse} onClose={() => setQrCourse(null)} />
    </div>
  );
}
