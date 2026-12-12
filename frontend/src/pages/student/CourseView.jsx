/**
 * 學生課程頁：播放器＋逐字稿＋影片清單＋AI 問答。
 * - 網址 ?video=<id>&t=<秒> 可直接跳到指定影片時間點（LINE 回覆中的連結使用）
 * - 實際觀看（自然播放，不含拖曳跳轉）累積達影片長度 80% 時記錄完成
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { get, post } from '../../api';
import { useAuth } from '../../auth';
import { PageHeader, useAsync, Loading, ErrorBox, ProgressBar, Badge, Tabs, fmtSec, fmtRelative, useToast, Empty } from '../../ui';
import Player from '../../components/Player';
import QAPanel from '../../components/QAPanel';
import AskShortcut from '../../components/AskShortcut';
import LineQrModal from '../../components/LineQrModal';
import HeatStrip from '../../components/HeatStrip';

function SummaryList({ state, onSeek }) {
  if (state.error) return <div className="muted pad">重點摘要暫時無法產生，請稍後再試</div>;
  if (!state.data) return <Loading text="整理重點中…" />;
  const { points, provider } = state.data;
  if (!points.length) return <div className="muted pad">這支影片還沒有逐字稿，無法整理重點</div>;
  return (
    <div className="summary">
      <ol className="summary-list">
        {points.map((p) => (
          <li key={p.startSec}>
            <button type="button" className="summary-time" onClick={() => onSeek(p.startSec)} aria-label={`跳到 ${fmtSec(p.startSec)}`}>▶ {fmtSec(p.startSec)}</button>
            <div>
              {p.title && <div className="strong">{p.title}</div>}
              <div>{p.text}</div>
            </div>
          </li>
        ))}
      </ol>
      <div className="muted small">{String(provider).startsWith('gemini') ? '由 Gemini 依課程片段整理' : '從課程片段擷取代表句'}</div>
    </div>
  );
}

function TranscriptList({ segments, current, onSeek }) {
  const boxRef = useRef(null);
  const activeIdx = segments.findIndex((s) => current >= s.startSec && current < s.endSec);
  useEffect(() => {
    const box = boxRef.current;
    const el = box?.querySelector(`[data-idx="${activeIdx}"]`);
    if (box && el) {
      const top = el.offsetTop - box.offsetTop;
      if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - 60) box.scrollTo({ top: Math.max(0, top - 40), behavior: 'smooth' });
    }
  }, [activeIdx]);
  if (!segments.length) return <div className="muted pad">此影片沒有逐字稿</div>;
  return (
    <div className="transcript" ref={boxRef}>
      {segments.map((s, i) => (
        <button key={s._id} type="button" data-idx={i} className={`seg${i === activeIdx ? ' active' : ''}`} onClick={() => onSeek(s.startSec)}>
          <span className="seg-time">{fmtSec(s.startSec)}</span>
          <span className="seg-text">{s.text}</span>
        </button>
      ))}
    </div>
  );
}

export default function CourseView({ manage = false }) {
  const { courseId } = useParams();
  const [params, setParams] = useSearchParams();
  const { meta, user } = useAuth();
  const base = user?.role === 'admin' ? '/admin' : user?.role === 'teacher' ? '/teacher' : '/student';
  const toast = useToast();
  const course = useAsync(() => get(`/courses/${courseId}`), [courseId]);
  const [videoId, setVideoId] = useState(null);
  const [segments, setSegments] = useState([]);
  const [seekTo, setSeekTo] = useState({ t: 0, n: 0 });
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [tab, setTab] = useState('videos');
  const [myQs, setMyQs] = useState(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [watchedPct, setWatchedPct] = useState(0);
  const [heat, setHeat] = useState({ data: null, error: null });
  const [summary, setSummary] = useState({ data: null, error: null });
  const asideRef = useRef(null);
  const watch = useRef({ prev: null, secs: new Set(), done: false, sending: false });
  const handledParam = useRef('');

  // 教師預覽：只看得到學生也看得到的影片（處理完成）
  const videos = useMemo(() => (course.data?.videos || []).filter((v) => !manage || v.processing?.status === 'completed'), [course.data, manage]);
  const video = videos.find((v) => v._id === videoId) || null;
  const courseVideoIds = useMemo(() => videos.map((v) => v._id), [videos]);

  // 初始選擇：網址參數 → 第一支未看完 → 第一支
  useEffect(() => {
    if (!videos.length) return;
    const qv = params.get('video');
    const qt = Math.floor(Number(params.get('t')) || 0);
    const key = `${qv}|${qt}`;
    if (qv && videos.some((v) => v._id === qv)) {
      // 每組網址參數只處理一次（避免資料重新整理時又跳回網址上的時間點）
      if (handledParam.current !== key) {
        handledParam.current = key;
        setVideoId(qv);
        if (qt) setSeekTo((s) => ({ t: qt, n: s.n + 1 }));
      }
    } else if (!videoId || !videos.some((v) => v._id === videoId)) {
      setVideoId((videos.find((v) => !v.watched) || videos[0])._id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videos, params]);

  // 換影片：載入逐字稿、記錄開啟、重置觀看追蹤
  useEffect(() => {
    if (!videoId) return undefined;
    let alive = true;
    const v = videos.find((x) => x._id === videoId);
    watch.current = { prev: null, secs: new Set(), done: !!v?.watched, sending: false };
    setWatchedPct(0);
    setCurrent(0);
    setDuration(v?.durationSec || 0);
    setSegments([]);
    get(`/courses/${courseId}/videos/${videoId}/transcript`).then((s) => alive && setSegments(s)).catch(() => {});
    setHeat({ data: null, error: null });
    setSummary({ data: null, error: null });
    get(`/courses/${courseId}/videos/${videoId}/heatmap`).then((d) => alive && setHeat({ data: d, error: null })).catch((e) => alive && setHeat({ data: null, error: e }));
    get(`/courses/${courseId}/videos/${videoId}/summary`).then((d) => alive && setSummary({ data: d, error: null })).catch((e) => alive && setSummary({ data: null, error: e }));
    // 教師預覽不記錄學習進度
    if (!manage) post(`/courses/${courseId}/videos/${videoId}/open`).catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId, courseId]);

  useEffect(() => {
    if (tab === 'mine') get(`/courses/${courseId}/my-questions`).then(setMyQs).catch(() => setMyQs([]));
  }, [tab, courseId]);

  const dur = duration || video?.durationSec || 0;

  // 學生問完一題，熱區可能改變
  const refreshHeat = useCallback(() => {
    if (!videoId) return;
    get(`/courses/${courseId}/videos/${videoId}/heatmap`).then((d) => setHeat({ data: d, error: null })).catch(() => {});
  }, [courseId, videoId]);

  const onTime = useCallback((t) => {
    setCurrent(t);
    const w = watch.current;
    if (w.prev !== null && t > w.prev && t - w.prev <= 3) {
      for (let s = Math.floor(w.prev); s < Math.floor(t); s += 1) w.secs.add(s);
    }
    w.prev = t;
    if (!dur || manage) return;
    const pct = Math.min(100, Math.round((w.secs.size / dur) * 100));
    setWatchedPct(pct);
    if (!w.done && !w.sending && w.secs.size >= dur * 0.8) {
      w.sending = true;
      post(`/courses/${courseId}/videos/${videoId}/complete`, { watchedSec: w.secs.size, durationSec: Math.round(dur) })
        .then((r) => {
          w.done = true;
          toast.success('🎉 已完成這支影片！');
          course.setData((c) => ({ ...c, progress: r.progress ?? c.progress, videos: c.videos.map((v) => (v._id === videoId ? { ...v, watched: true } : v)) }));
        })
        .catch(() => { w.sending = false; });
    }
  }, [dur, courseId, videoId, toast, course, manage]);

  const selectVideo = (id, t = 0, jump = false) => {
    const next = new URLSearchParams(params);
    next.set('video', id);
    if (t) next.set('t', String(Math.floor(t))); else next.delete('t');
    handledParam.current = `${id}|${Math.floor(t) || 0}`;
    if (id !== videoId) setVideoId(id);
    setSeekTo((s) => ({ t, n: jump ? s.n + 1 : s.n }));
    setParams(next, { replace: true });
  };

  const jump = (s) => {
    selectVideo(s.videoId, s.startSec, true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const seekInVideo = (t) => {
    watch.current.prev = null;
    setSeekTo((s) => ({ t, n: s.n + 1 }));
  };

  if (course.loading) return <Loading />;
  if (course.error) {
    return (
      <div className="page">
        <ErrorBox error={course.error} onRetry={course.reload} />
        <Link to={`${base}/courses`}>{manage ? '← 回課程管理' : '← 回到我的課程'}</Link>
      </div>
    );
  }
  const c = course.data;

  return (
    <div className="page">
      <PageHeader title={c.title} subtitle={manage ? '教師預覽・以學生的畫面檢視這門課' : `授課教師：${c.teacherName || '—'}`}
        actions={manage ? <Link className="btn btn-sm" to={`${base}/courses`}>← 回課程管理</Link> : (
          <>
            <div className="progress-inline">
              <span className="small muted">課程進度 {c.progress}%</span>
              <ProgressBar value={c.progress} label="課程進度" />
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setQrOpen(true)}>💬 LINE 詢問助教</button>
          </>
        )} />
      {!videos.length ? (
        <Empty icon="🎞️" title="這門課還沒有可觀看的影片">{manage ? '影片處理完成後，學生就看得到，這裡也會出現。' : '老師上傳的影片處理完成後就會出現在這裡。'}</Empty>
      ) : (
        <div className="course-layout">
          <div className="course-main">
            <Player video={video} segments={segments} seekTo={seekTo} onTime={onTime} onDuration={setDuration} />
            <HeatStrip data={heat.data} error={heat.error} current={current} onSeek={seekInVideo} manage={manage} />
            <div className="video-meta">
              <div>
                <h2>{video?.title}</h2>
                <div className="muted small">
                  {dur ? `長度 ${fmtSec(dur)}` : ''}
                  {!manage && <>・本次已觀看 {watchedPct}%{video?.watched ? <Badge tone="green">✓ 已完成</Badge> : <span>（觀看達 80% 記為完成）</span>}</>}
                </div>
              </div>
            </div>
            <Tabs value={tab} onChange={setTab} tabs={[
              { value: 'videos', label: '影片清單', count: videos.length },
              { value: 'summary', label: '重點摘要' },
              { value: 'transcript', label: '逐字稿' },
              ...(manage ? [] : [{ value: 'mine', label: '我的提問' }]),
            ]} />
            {tab === 'summary' && <SummaryList state={summary} onSeek={seekInVideo} />}
            {tab === 'videos' && (
              <div className="playlist">
                {videos.map((v, i) => (
                  <button key={v._id} type="button" className={`pl-item${v._id === videoId ? ' active' : ''}`} onClick={() => selectVideo(v._id)}>
                    <span className="pl-no">{v.watched ? '✓' : i + 1}</span>
                    <span className="pl-title">{v.title}</span>
                    <span className="pl-meta">
                      {v.playback?.kind === 'youtube' && <Badge tone="red">YouTube</Badge>}
                      {v.playback?.kind === 'transcript' && <Badge>逐字稿</Badge>}
                      {v.durationSec ? fmtSec(v.durationSec) : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {tab === 'transcript' && <TranscriptList segments={segments} current={current} onSeek={seekInVideo} />}
            {tab === 'mine' && (
              !myQs ? <Loading /> : !myQs.length ? <div className="muted pad">你還沒有在這門課提問過</div> : (
                <ul className="simple-list">
                  {myQs.map((q) => (
                    <li key={q._id} className="row between">
                      <span>{q.question}</span>
                      <span className="row gap-sm">
                        <Badge tone={q.channel === 'line' ? 'green' : 'gray'}>{q.channel === 'line' ? 'LINE' : '網頁'}</Badge>
                        <Badge tone={q.status === 'answered' ? 'blue' : q.status === 'no_match' ? 'amber' : 'red'}>{q.status === 'answered' ? '已回答' : q.status === 'no_match' ? '課程未涵蓋' : '失敗'}</Badge>
                        <span className="muted small">{fmtRelative(q.createdAt)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )
            )}
          </div>
          <AskShortcut targetRef={asideRef} />
          <aside className="course-aside" ref={asideRef}>
            <QAPanel courseId={courseId} courseVideoIds={courseVideoIds} onJump={jump} onAnswered={refreshHeat} suggestions={c.suggestions} maxLen={meta?.limits?.maxQuestionLength || 50} />
          </aside>
        </div>
      )}
      <LineQrModal open={qrOpen} course={c} onClose={() => setQrOpen(false)} />
    </div>
  );
}
