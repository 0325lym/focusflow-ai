/**
 * 上傳影片（UC-03）：本機多檔批次上傳（同名字幕自動配對）＋ YouTube 連結。
 * 上傳後以 3 秒輪詢追蹤批次處理進度；追蹤中的批次記在 localStorage，重新整理後自動恢復。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get, post, postForm, uploadWithProgress } from '../../api';
import { useAuth } from '../../auth';
import {
  PageHeader, useAsync, Loading, ErrorBox, Tabs, Field, Badge, ProcessingBadge, YoutubeBadge, ProgressBar, fmtBytes, fmtRelative, useToast, useInterval, Empty,
} from '../../ui';

const VIDEO_RE = /\.(mp4|mov|mkv)$/i;
const SUB_RE = /\.(srt|vtt|txt)$/i;
const TRACK_KEY = 'focusflow.trackedBatches';
const stem = (n) => n.replace(/\.[^.]+$/, '').trim();
const BATCH_STATUS = { creating: ['amber', '建立中'], processing: ['blue', '處理中'], completed: ['green', '全部完成'], partial: ['amber', '部分失敗'], failed: ['red', '全部失敗'] };
const ITEM_STATUS = { duplicate: ['gray', '重複略過'], failed: ['red', '未建立'] };

function readTracked() {
  try { return JSON.parse(localStorage.getItem(TRACK_KEY) || '[]'); } catch { return []; }
}
function writeTracked(ids) { localStorage.setItem(TRACK_KEY, JSON.stringify(ids.slice(0, 5))); }

function BatchCard({ batchId, initial, onRemove, base }) {
  const toast = useToast();
  const [batch, setBatch] = useState(initial || null);
  const [error, setError] = useState(null);
  const load = async () => {
    try { setBatch(await get(`/videos/batches/${batchId}`)); setError(null); } catch (e) { setError(e); if (e.status === 404 || e.status === 403) onRemove?.(batchId); }
  };
  useEffect(() => { if (!initial) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [batchId]);
  const active = !batch || ['creating', 'processing'].includes(batch.status)
    || batch.items.some((it) => ['queued', 'processing'].includes(it.video?.processing?.status) || it.video?.youtubeUpload?.status === 'uploading');
  useInterval(load, 3000, active);

  const retry = async (it) => {
    try { setBatch(await post(`/videos/batches/${batchId}/items/${it.videoId}/retry`)); toast.success('已重新排入處理'); } catch (e) { toast.error(e); }
  };

  if (!batch) return <div className="card">{error ? <ErrorBox error={error} onRetry={load} /> : <Loading text="讀取批次狀態…" />}</div>;
  const done = batch.items.filter((it) => it.video?.processing?.status === 'completed').length;
  const total = batch.items.filter((it) => it.videoId).length;
  return (
    <div className="card batch-card">
      <div className="row between wrap">
        <div>
          <span className="strong">{batch.courseTitle}</span>
          <span className="muted small">　批次建立於 {fmtRelative(batch.createdAt)}</span>
        </div>
        <div className="row gap-sm">
          <Badge tone={BATCH_STATUS[batch.status]?.[0]}>{BATCH_STATUS[batch.status]?.[1] || batch.status}</Badge>
          {onRemove && !active && <button type="button" className="link-btn" onClick={() => onRemove(batchId)}>不再追蹤</button>}
        </div>
      </div>
      {total > 0 && <div className="row gap-sm"><ProgressBar value={(done / total) * 100} tone="green" label="批次完成度" /><span className="small nowrap">{done}/{total}</span></div>}
      <ul className="batch-items">
        {batch.items.map((it, i) => (
          <li key={`${it.videoId || it.fileName}-${i}`}>
            <div className="row between wrap">
              <span><span className="strong">{it.video?.title || it.fileName}</span><span className="muted small">　{fmtBytes(it.size)}</span></span>
              <span className="row gap-xs">
                {it.video ? <><ProcessingBadge processing={it.video.processing} /><YoutubeBadge yt={it.video.youtubeUpload} /></> : <Badge tone={ITEM_STATUS[it.status]?.[0]}>{ITEM_STATUS[it.status]?.[1] || it.status}</Badge>}
                {it.video?.processing?.status === 'failed' && <button type="button" className="btn btn-xs" onClick={() => retry(it)}>重試</button>}
              </span>
            </div>
            {it.error && <div className="text-danger small">{it.error}</div>}
            {it.video?.processing?.status === 'failed' && <div className="text-danger small">{it.video.processing.error}　<Link to={`${base}/courses`}>到課程管理上傳逐字稿</Link></div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function LocalUpload({ courses, courseId, setCourseId, onCreated }) {
  const { meta } = useAuth();
  const toast = useToast();
  const maxBatch = meta?.limits?.maxBatch || 10;
  const maxMb = meta?.limits?.maxVideoMb || 500;
  const [files, setFiles] = useState([]);
  const [drag, setDrag] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const abortRef = useRef(null);
  const inputRef = useRef(null);

  const add = (list) => {
    setError('');
    const next = [...files];
    const problems = [];
    for (const f of list) {
      if (next.some((x) => x.name === f.name && x.size === f.size)) continue;
      if (VIDEO_RE.test(f.name)) {
        if (f.size > maxMb * 1024 * 1024) { problems.push(`「${f.name}」超過 ${maxMb} MB`); continue; }
        if (next.filter((x) => VIDEO_RE.test(x.name)).length >= maxBatch) { problems.push(`一次最多 ${maxBatch} 支影片`); continue; }
        next.push(f);
      } else if (SUB_RE.test(f.name)) next.push(f);
      else problems.push(`「${f.name}」格式不支援（影片：MP4/MOV/MKV；字幕：SRT/VTT/TXT）`);
    }
    if (problems.length) setError([...new Set(problems)].join('；'));
    setFiles(next);
  };

  const videos = files.filter((f) => VIDEO_RE.test(f.name));
  const subs = files.filter((f) => SUB_RE.test(f.name));
  const matched = (v) => subs.find((s) => stem(s.name) === stem(v.name));
  const orphanSubs = subs.filter((s) => !videos.some((v) => stem(v.name) === stem(s.name)));
  const totalBytes = files.reduce((n, f) => n + f.size, 0);

  const start = async () => {
    if (!courseId) { setError('請先選擇課程'); return; }
    if (!videos.length) { setError('請加入至少一支影片'); return; }
    setError('');
    const fd = new FormData();
    fd.append('courseId', courseId);
    videos.forEach((v) => fd.append('videos', v, v.name));
    subs.forEach((s) => fd.append('transcripts', s, s.name));
    setProgress(0);
    const job = uploadWithProgress('/videos/batches', fd, setProgress);
    abortRef.current = job.abort;
    try {
      const batch = await job.promise;
      const created = batch.items.filter((it) => it.videoId).length;
      toast.success(`上傳完成：建立 ${created} 支影片，開始自動處理`);
      setFiles([]);
      onCreated(batch);
    } catch (e) {
      setError(e.message);
    } finally {
      setProgress(null);
      abortRef.current = null;
    }
  };

  return (
    <div className="stack">
      <Field label="上傳到課程" required>
        <select className="input" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
          <option value="">請選擇課程…</option>
          {courses.map((c) => <option key={c._id} value={c._id}>{c.title}{c.teacherName ? `（${c.teacherName}）` : ''}</option>)}
        </select>
      </Field>
      <div className={`dropzone${drag ? ' drag' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); add([...e.dataTransfer.files]); }}
        onClick={() => inputRef.current?.click()} role="button" tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click(); } }}>
        <div className="dz-icon" aria-hidden="true">📁</div>
        <div className="strong">把影片與字幕檔拖曳到這裡，或點擊選擇檔案</div>
        <div className="muted small">影片 MP4／MOV／MKV，單檔 {maxMb} MB 內，一次最多 {maxBatch} 支。字幕（SRT／VTT／TXT）與影片同檔名會自動配對，可略過語音轉文字。</div>
        <input ref={inputRef} type="file" multiple hidden accept=".mp4,.mov,.mkv,.srt,.vtt,.txt" onChange={(e) => { add([...e.target.files]); e.target.value = ''; }} />
      </div>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {files.length > 0 && (
        <div className="card card-flat">
          <div className="row between"><span className="strong">待上傳：{videos.length} 支影片、{subs.length} 個字幕（{fmtBytes(totalBytes)}）</span>
            <button type="button" className="link-btn" onClick={() => setFiles([])} disabled={progress !== null}>全部清除</button></div>
          <ul className="file-list">
            {videos.map((v) => (
              <li key={v.name + v.size}>
                <span>🎞️ {v.name} <span className="muted small">{fmtBytes(v.size)}</span></span>
                <span className="row gap-xs">
                  {matched(v) ? <Badge tone="green">字幕：{matched(v).name}</Badge> : <Badge tone="gray">無字幕，將自動語音轉文字</Badge>}
                  <button type="button" className="icon-btn" aria-label={`移除 ${v.name}`} disabled={progress !== null} onClick={() => setFiles(files.filter((f) => f !== v))}>✕</button>
                </span>
              </li>
            ))}
            {orphanSubs.map((s) => (
              <li key={s.name + s.size}>
                <span>📝 {s.name}</span>
                <span className="row gap-xs"><Badge tone="amber">找不到同名影片，不會使用</Badge>
                  <button type="button" className="icon-btn" aria-label={`移除 ${s.name}`} disabled={progress !== null} onClick={() => setFiles(files.filter((f) => f !== s))}>✕</button></span>
              </li>
            ))}
          </ul>
          {progress !== null ? (
            <div className="stack">
              <div className="row gap-sm"><ProgressBar value={progress} label="上傳進度" /><span className="small nowrap">{progress}%</span></div>
              <div className="row between"><span className="muted small">{progress < 100 ? '上傳中，請勿關閉頁面…' : '上傳完成，伺服器檢查檔案中…'}</span>
                {progress < 100 && <button type="button" className="btn btn-sm" onClick={() => abortRef.current?.()}>取消上傳</button>}</div>
            </div>
          ) : (
            <div className="row end"><button type="button" className="btn btn-primary" onClick={start} disabled={!videos.length || !courseId}>開始上傳</button></div>
          )}
        </div>
      )}
    </div>
  );
}

function YoutubeForm({ courses, courseId, setCourseId, base }) {
  const toast = useToast();
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!courseId) { setError('請先選擇課程'); return; }
    const fd = new FormData();
    fd.append('courseId', courseId);
    fd.append('url', url);
    if (title.trim()) fd.append('title', title.trim());
    if (file) fd.append('transcript', file);
    else if (text.trim()) fd.append('transcriptText', text);
    setBusy(true);
    try {
      const v = await postForm('/videos/youtube', fd);
      setCreated(v);
      toast.success(`已加入「${v.title}」，開始處理`);
      setUrl(''); setTitle(''); setText(''); setFile(null);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <form className="stack" onSubmit={submit}>
      <Field label="加入到課程" required>
        <select className="input" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
          <option value="">請選擇課程…</option>
          {courses.map((c) => <option key={c._id} value={c._id}>{c.title}{c.teacherName ? `（${c.teacherName}）` : ''}</option>)}
        </select>
      </Field>
      <Field label="YouTube 網址" hint="支援 youtube.com/watch、youtu.be、Shorts 連結" required>
        <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=..." required />
      </Field>
      <Field label="影片標題（選填）" hint="留空會自動抓取 YouTube 標題">
        <input className="input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="逐字稿檔案（選填）"><input type="file" accept=".srt,.vtt,.txt" onChange={(e) => setFile(e.target.files[0] || null)} /></Field>
      {!file && (
        <Field label="或貼上逐字稿（選填）" hint="可含時間標記，例如 [00:15] 內容；沒有逐字稿時會嘗試語音轉文字">
          <textarea className="input" rows={5} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
      )}
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {created && <div className="alert alert-success">已建立「{created.title}」，可到 <Link to={`${base}/courses`}>課程管理</Link> 查看處理進度。</div>}
      <div className="row end"><button className="btn btn-primary" disabled={busy || !url.trim()}>{busy ? '建立中…' : '加入影片'}</button></div>
    </form>
  );
}

export default function Upload() {
  const { user } = useAuth();
  const base = user.role === 'admin' ? '/admin' : '/teacher';
  const [params] = useSearchParams();
  const courses = useAsync(() => get('/courses'), []);
  const [tab, setTab] = useState('local');
  const [courseId, setCourseId] = useState(params.get('courseId') || '');
  const [tracked, setTracked] = useState(readTracked);
  const [fresh, setFresh] = useState({});
  const history = useAsync(() => get('/videos/batches?limit=10'), []);

  useEffect(() => { writeTracked(tracked); }, [tracked]);
  const onCreated = (batch) => {
    setFresh((f) => ({ ...f, [batch._id]: batch }));
    setTracked((t) => [batch._id, ...t.filter((x) => x !== batch._id)]);
    history.reload({ silent: true });
  };
  const untrack = (id) => setTracked((t) => t.filter((x) => x !== id));
  const historyOthers = useMemo(() => (history.data || []).filter((b) => !tracked.includes(b._id)), [history.data, tracked]);

  return (
    <div className="page">
      <PageHeader title="上傳影片" subtitle="上傳後系統會自動完成語音轉文字、切段與向量索引，學生就能針對影片提問" />
      <ErrorBox error={courses.error} onRetry={courses.reload} />
      {courses.loading ? <Loading /> : !courses.data?.length ? (
        <Empty icon="📚" title="請先建立課程"><Link to={`${base}/courses`}>前往課程管理</Link></Empty>
      ) : (
        <div className="grid-upload">
          <div className="card">
            <Tabs value={tab} onChange={setTab} tabs={[{ value: 'local', label: '本機影片' }, { value: 'youtube', label: 'YouTube 連結' }]} />
            {tab === 'local'
              ? <LocalUpload courses={courses.data} courseId={courseId} setCourseId={setCourseId} onCreated={onCreated} />
              : <YoutubeForm courses={courses.data} courseId={courseId} setCourseId={setCourseId} base={base} />}
          </div>
          <div className="stack">
            <h2>處理進度</h2>
            {!tracked.length && <div className="muted">上傳後會在這裡即時顯示每支影片的處理階段。</div>}
            {tracked.map((id) => <BatchCard key={id} batchId={id} initial={fresh[id]} onRemove={untrack} base={base} />)}
            {historyOthers.length > 0 && (
              <details className="card card-flat">
                <summary className="strong">較早的上傳批次（{historyOthers.length}）</summary>
                <div className="stack">{historyOthers.map((b) => <BatchCard key={b._id} batchId={b._id} initial={b} base={base} />)}</div>
              </details>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
