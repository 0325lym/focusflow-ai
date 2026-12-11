/** 課程管理（教師：自己的課程；管理員：全部課程並可指定授課教師） */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { get, post, del } from '../../api';
import {
  PageHeader, useAsync, Loading, ErrorBox, Empty, Badge, ProcessingBadge, YoutubeBadge, fmtSec, fmtBytes, fmtRelative, useToast, useConfirm, useInterval,
} from '../../ui';
import { CourseFormModal, StudentsModal, FaqModal, QuestionsModal, MountModal, TranscriptModal, COURSE_STATUS } from './courseModals';

const SOURCE_LABEL = { upload: '本機上傳', youtube: 'YouTube 連結', demo: '示範逐字稿' };

function VideoTable({ course, base, onChanged }) {
  const toast = useToast();
  const confirm = useConfirm();
  const vids = useAsync(() => get(`/courses/${course._id}/videos`), [course._id]);
  const [transcriptFor, setTranscriptFor] = useState(null);
  const [mountOpen, setMountOpen] = useState(false);
  const active = vids.data?.some((v) => ['queued', 'processing'].includes(v.processing?.status) || v.youtubeUpload?.status === 'uploading');
  useInterval(() => vids.reload({ silent: true }), 3000, !!active);

  const act = async (fn, okMsg) => {
    try { await fn(); if (okMsg) toast.success(okMsg); vids.reload({ silent: true }); onChanged?.(); } catch (e) { toast.error(e); }
  };

  const remove = async (v) => {
    const ok = await confirm({
      title: '刪除影片',
      message: `確定要刪除「${v.title}」嗎？影片、逐字稿片段會一併刪除，所有掛載此影片的課程都會移除，相關 FAQ 快取會清除；已上傳的 YouTube 影片會改為私人。此動作無法復原。`,
      confirmText: '刪除影片', danger: true,
    });
    if (ok) act(() => del(`/videos/${v._id}`), '影片已刪除');
  };
  const unmount = async (v) => {
    const ok = await confirm({ title: '解除掛載', message: `從本課程移除「${v.title}」？影片仍保留在原課程「${v.ownerCourseTitle}」。`, confirmText: '解除掛載' });
    if (ok) act(() => del(`/courses/${course._id}/videos/${v._id}/mount`), '已解除掛載');
  };

  return (
    <div className="video-table">
      <div className="row between">
        <span className="strong">課程影片</span>
        <div className="row gap-sm">
          <button type="button" className="btn btn-sm" onClick={() => setMountOpen(true)}>🔗 掛載既有影片</button>
          <Link className="btn btn-sm btn-primary" to={`${base}/upload?courseId=${course._id}`}>⬆️ 上傳影片</Link>
        </div>
      </div>
      <ErrorBox error={vids.error} onRetry={vids.reload} />
      {vids.loading ? <Loading /> : !vids.data?.length ? <div className="muted pad center">這門課還沒有影片</div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>影片</th><th>來源</th><th>處理狀態</th><th>片段</th><th>長度</th><th>操作</th></tr></thead>
            <tbody>
              {vids.data.map((v) => (
                <tr key={v._id}>
                  <td>
                    <div className="strong">{v.title}</div>
                    <div className="muted small">
                      {v.mounted && <Badge tone="violet">掛載自「{v.ownerCourseTitle}」</Badge>} {v.originalName || ''} {v.size ? `・${fmtBytes(v.size)}` : ''}・{fmtRelative(v.createdAt)}
                    </div>
                    {v.processing?.status === 'failed' && <div className="text-danger small">{v.processing.error}</div>}
                  </td>
                  <td className="small">{SOURCE_LABEL[v.sourceType] || v.sourceType}{v.hasTranscript && <div className="muted">含逐字稿</div>}</td>
                  <td><ProcessingBadge processing={v.processing} /><div><YoutubeBadge yt={v.youtubeUpload} /></div>
                    {v.youtubeUpload?.status === 'failed' && v.youtubeUpload.error && <div className="text-danger small">{v.youtubeUpload.error}</div>}
                  </td>
                  <td>{v.segmentCount || '—'}</td>
                  <td>{v.durationSec ? fmtSec(v.durationSec) : '—'}</td>
                  <td>
                    <div className="row gap-xs wrap">
                      {v.processing?.status === 'failed' && <button type="button" className="btn btn-xs" onClick={() => act(() => post(`/videos/${v._id}/retry`), '已重新排入處理')}>重試處理</button>}
                      {v.processing?.status !== 'processing' && v.sourceType !== 'demo' && !v.mounted && <button type="button" className="btn btn-xs" onClick={() => setTranscriptFor(v)}>{v.hasTranscript ? '更新逐字稿' : '上傳逐字稿'}</button>}
                      {v.youtubeUpload?.status === 'failed' && <button type="button" className="btn btn-xs" onClick={() => act(() => post(`/videos/${v._id}/youtube/retry`), '已重新上傳 YouTube')}>重試 YouTube</button>}
                      {v.mounted
                        ? <button type="button" className="btn btn-xs btn-ghost-danger" onClick={() => unmount(v)}>解除掛載</button>
                        : <button type="button" className="btn btn-xs btn-ghost-danger" disabled={v.processing?.status === 'processing'} onClick={() => remove(v)}>刪除</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <TranscriptModal open={!!transcriptFor} video={transcriptFor} onClose={() => setTranscriptFor(null)} onDone={() => vids.reload({ silent: true })} />
      <MountModal open={mountOpen} course={course} onClose={() => setMountOpen(false)} onMounted={() => { vids.reload({ silent: true }); onChanged?.(); }} />
    </div>
  );
}

export default function TeacherCourses({ admin = false }) {
  const toast = useToast();
  const confirm = useConfirm();
  const base = admin ? '/admin' : '/teacher';
  const list = useAsync(() => get('/courses'), []);
  const [expanded, setExpanded] = useState(null);
  const [form, setForm] = useState({ open: false, course: null });
  const [modal, setModal] = useState({ kind: null, course: null });
  const [kw, setKw] = useState('');
  const [status, setStatus] = useState('');

  const removeCourse = async (c) => {
    const ok = await confirm({
      title: '刪除課程',
      message: (
        <div className="stack">
          <p>確定要刪除「<b>{c.title}</b>」嗎？以下資料會一併刪除且無法復原：</p>
          <ul className="bullets">
            <li>此課程上傳的 {c.videoCount} 支影片與所有片段（掛載到其他課程的也會移除）</li>
            <li>修課名單（{c.studentCount} 位學生）、提問紀錄與 AI 對話</li>
            <li>FAQ 快取；由此課程產生的教學短片會封存並從學生短片牆下架</li>
          </ul>
        </div>
      ),
      confirmText: '永久刪除', danger: true,
    });
    if (!ok) return;
    try {
      const r = await del(`/courses/${c._id}`);
      toast.success(`課程已刪除（影片 ${r.videos} 支、封存短片 ${r.archivedShorts} 支）`);
      list.reload({ silent: true });
    } catch (e) { toast.error(e); }
  };

  const items = (list.data || []).filter((c) => (!status || c.status === status) && (!kw || c.title.includes(kw) || (c.teacherName || '').includes(kw)));

  return (
    <div className="page">
      <PageHeader title="課程管理" subtitle={admin ? '管理全站課程、授課教師、修課名單與影片' : '建立課程、上傳與管理影片、維護修課名單'}
        actions={<button type="button" className="btn btn-primary" onClick={() => setForm({ open: true, course: null })}>＋ 新增課程</button>} />
      <div className="toolbar">
        <input className="input" placeholder={admin ? '搜尋課程或教師' : '搜尋課程'} value={kw} onChange={(e) => setKw(e.target.value)} aria-label="搜尋" />
        <select className="input" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="狀態篩選">
          <option value="">全部狀態</option>
          <option value="published">已發布</option>
          <option value="draft">草稿</option>
          <option value="archived">已封存</option>
        </select>
      </div>
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading ? <Loading /> : !items.length ? (
        <Empty icon="📚" title={list.data?.length ? '沒有符合條件的課程' : '還沒有課程'}>{!list.data?.length && '按右上角「新增課程」建立第一門課。'}</Empty>
      ) : (
        <div className="stack">
          {items.map((c) => {
            const open = expanded === c._id;
            return (
              <div key={c._id} className={`course-row${open ? ' open' : ''}`}>
                <div className="course-row-head">
                  <button type="button" className="expand-btn" onClick={() => setExpanded(open ? null : c._id)} aria-expanded={open} aria-label={open ? '收合影片' : '展開影片'}>{open ? '▾' : '▸'}</button>
                  <div className="course-row-main" onClick={() => setExpanded(open ? null : c._id)} role="presentation">
                    <div className="row gap-sm wrap">
                      <span className="strong big">{c.title}</span>
                      <Badge tone={COURSE_STATUS[c.status]?.[0]}>{COURSE_STATUS[c.status]?.[1]}</Badge>
                    </div>
                    <div className="muted small">
                      {admin && <>授課：{c.teacherName}・</>}影片 {c.completedVideoCount}/{c.videoCount}・片段 {c.segmentCount}・學生 {c.studentCount}・提問 {c.questionCount}・FAQ {c.faqCount}
                    </div>
                  </div>
                  <div className="row gap-xs wrap">
                    <Link className="btn btn-sm" to={`${base}/courses/${c._id}/preview`} title="用學生的畫面檢視這門課：影片、重點摘要、提問熱區">👁 預覽</Link>
                    <button type="button" className="btn btn-sm" onClick={() => setModal({ kind: 'students', course: c })}>👥 學生</button>
                    <button type="button" className="btn btn-sm" onClick={() => setModal({ kind: 'questions', course: c })}>💬 提問</button>
                    <button type="button" className="btn btn-sm" onClick={() => setModal({ kind: 'faq', course: c })}>⚡ FAQ</button>
                    <button type="button" className="btn btn-sm" onClick={() => setForm({ open: true, course: c })}>✏️ 編輯</button>
                    <button type="button" className="btn btn-sm btn-ghost-danger" onClick={() => removeCourse(c)}>刪除</button>
                  </div>
                </div>
                {c.description && open && <p className="course-row-desc">{c.description}</p>}
                {open && <VideoTable course={c} base={base} onChanged={() => list.reload({ silent: true })} />}
              </div>
            );
          })}
        </div>
      )}
      <CourseFormModal open={form.open} course={form.course} admin={admin} onClose={() => setForm({ open: false, course: null })} onSaved={() => list.reload({ silent: true })} />
      <StudentsModal open={modal.kind === 'students'} course={modal.course} onClose={() => setModal({ kind: null, course: null })} onChanged={() => list.reload({ silent: true })} />
      <FaqModal open={modal.kind === 'faq'} course={modal.course} onClose={() => setModal({ kind: null, course: null })} />
      <QuestionsModal open={modal.kind === 'questions'} course={modal.course} onClose={() => setModal({ kind: null, course: null })} />
    </div>
  );
}
