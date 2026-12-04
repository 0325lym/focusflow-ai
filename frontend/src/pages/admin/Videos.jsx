import { useEffect, useState } from 'react';
import { get, post, del, qs } from '../../api';
import { PageHeader, useAsync, Loading, ErrorBox, ProcessingBadge, YoutubeBadge, Badge, fmtSec, fmtBytes, fmtRelative, useToast, useConfirm, useInterval } from '../../ui';

const SOURCE_LABEL = { upload: '本機上傳', youtube: 'YouTube', demo: '示範逐字稿' };

export default function AdminVideos() {
  const toast = useToast();
  const confirm = useConfirm();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 300); return () => clearTimeout(t); }, [q]);
  const list = useAsync(() => get(`/admin/videos${qs({ q: debounced, status })}`), [debounced, status]);
  const active = list.data?.some((v) => ['queued', 'processing'].includes(v.processing?.status));
  useInterval(() => list.reload({ silent: true }), 3000, !!active);

  const act = async (fn, msg) => { try { await fn(); toast.success(msg); list.reload({ silent: true }); } catch (e) { toast.error(e); } };
  const remove = async (v) => {
    const ok = await confirm({ title: '刪除影片', message: `確定要刪除「${v.title}」嗎？影片片段會一併刪除，${v.mountedCourseCount} 門課程會移除此影片並清除 FAQ 快取，YouTube 影片改為私人。此動作無法復原。`, confirmText: '刪除', danger: true });
    if (ok) act(() => del(`/videos/${v._id}`), '影片已刪除');
  };
  const counts = (list.data || []).reduce((m, v) => { m[v.processing?.status] = (m[v.processing?.status] || 0) + 1; return m; }, {});

  return (
    <div className="page">
      <PageHeader title="影片管理" subtitle="檢視全站影片處理狀態、重試失敗項目" />
      <div className="toolbar">
        <input className="input" placeholder="搜尋影片標題" value={q} onChange={(e) => setQ(e.target.value)} aria-label="搜尋影片" />
        <select className="input" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="狀態篩選">
          <option value="">全部狀態</option>
          <option value="queued">排隊中</option>
          <option value="processing">處理中</option>
          <option value="completed">完成</option>
          <option value="failed">失敗</option>
        </select>
        {!status && list.data && <span className="muted small">完成 {counts.completed || 0}・處理中 {(counts.processing || 0) + (counts.queued || 0)}・失敗 {counts.failed || 0}</span>}
      </div>
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? <Loading /> : (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>影片</th><th>課程／教師</th><th>來源</th><th>狀態</th><th>片段</th><th>長度</th><th>上傳</th><th /></tr></thead>
            <tbody>
              {(list.data || []).map((v) => (
                <tr key={v._id}>
                  <td><div className="strong">{v.title}</div><div className="muted small">{v.originalName || ''}{v.size ? `・${fmtBytes(v.size)}` : ''}</div>
                    {v.processing?.status === 'failed' && <div className="text-danger small">{v.processing.error}</div>}</td>
                  <td className="small">{v.courseTitle}<div className="muted">{v.teacherName}{v.mountedCourseCount > 1 ? `・掛載於 ${v.mountedCourseCount} 門課` : ''}</div></td>
                  <td className="small">{SOURCE_LABEL[v.sourceType] || v.sourceType}</td>
                  <td><ProcessingBadge processing={v.processing} /><div><YoutubeBadge yt={v.youtubeUpload} /></div></td>
                  <td>{v.segmentCount || '—'}</td>
                  <td>{v.durationSec ? fmtSec(v.durationSec) : '—'}</td>
                  <td className="muted small nowrap">{fmtRelative(v.createdAt)}</td>
                  <td className="right">
                    <div className="row gap-xs end">
                      {v.processing?.status === 'failed' && <button type="button" className="btn btn-xs" onClick={() => act(() => post(`/videos/${v._id}/retry`), '已重新排入處理')}>重試</button>}
                      {v.youtubeUpload?.status === 'failed' && <button type="button" className="btn btn-xs" onClick={() => act(() => post(`/videos/${v._id}/youtube/retry`), '已重新上傳 YouTube')}>重試 YouTube</button>}
                      <button type="button" className="btn btn-xs btn-ghost-danger" disabled={v.processing?.status === 'processing'} onClick={() => remove(v)}>刪除</button>
                    </div>
                  </td>
                </tr>
              ))}
              {!list.data?.length && <tr><td colSpan={8} className="center muted">沒有符合條件的影片</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <div className="muted small"><Badge>提示</Badge> 影片上傳與掛載請到「課程管理」或「上傳影片」操作。</div>
    </div>
  );
}
