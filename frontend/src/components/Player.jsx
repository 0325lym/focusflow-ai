/**
 * 影片播放器：
 * - youtube：YouTube IFrame Player API（可跳轉、回報播放時間）；API 載入失敗時退回一般嵌入
 * - file：HTML5 <video>（本機上傳影片 /uploads/videos）；無法播放時改用逐字稿模式
 * - transcript：逐字稿播放器（示範影片無實際影音，依時間軸顯示字幕，可播放／暫停／跳轉／變速）
 * 父元件以 seekTo={ t, n } 觸發跳轉（n 變化即重新跳轉），以 onTime 取得目前秒數。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtSec } from '../ui';

let ytApiPromise = null;
function loadYoutubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), 8000);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { clearTimeout(timer); prev?.(); resolve(window.YT); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.async = true;
    s.onerror = () => { clearTimeout(timer); reject(new Error('load failed')); };
    document.head.appendChild(s);
  }).catch((e) => { ytApiPromise = null; throw e; });
  return ytApiPromise;
}

function YoutubePlayer({ youtubeId, seekTo, onTime, onDuration, onEnded }) {
  const hostRef = useRef(null);
  const playerRef = useRef(null);
  const [fallback, setFallback] = useState(false);
  const [fallbackStart, setFallbackStart] = useState(Math.floor(seekTo?.t || 0));
  const cb = useRef({ onTime, onDuration, onEnded });
  cb.current = { onTime, onDuration, onEnded };

  useEffect(() => {
    let alive = true;
    let poll = null;
    setFallback(false);
    loadYoutubeApi().then((YT) => {
      if (!alive || !hostRef.current) return;
      const el = document.createElement('div');
      hostRef.current.innerHTML = '';
      hostRef.current.appendChild(el);
      playerRef.current = new YT.Player(el, {
        videoId: youtubeId,
        width: '100%',
        height: '100%',
        playerVars: { start: Math.floor(seekTo?.t || 0), rel: 0, modestbranding: 1, playsinline: 1 },
        events: {
          onReady: (e) => { const d = e.target.getDuration?.(); if (d) cb.current.onDuration?.(d); },
          onStateChange: (e) => {
            if (e.data === 0) cb.current.onEnded?.();
            const d = e.target.getDuration?.();
            if (d) cb.current.onDuration?.(d);
          },
        },
      });
      poll = setInterval(() => {
        const p = playerRef.current;
        if (p?.getCurrentTime && p.getPlayerState?.() === 1) cb.current.onTime?.(p.getCurrentTime());
      }, 500);
    }).catch(() => { if (alive) setFallback(true); });
    return () => {
      alive = false;
      if (poll) clearInterval(poll);
      try { playerRef.current?.destroy?.(); } catch { /* ignore */ }
      playerRef.current = null;
    };
    // 只在換影片時重建播放器
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [youtubeId]);

  useEffect(() => {
    if (!seekTo || seekTo.n === 0) return;
    const p = playerRef.current;
    if (p?.seekTo) { p.seekTo(seekTo.t, true); p.playVideo?.(); } else setFallbackStart(Math.floor(seekTo.t));
  }, [seekTo]);

  if (fallback) {
    return (
      <div className="player-frame">
        <iframe key={fallbackStart} title="YouTube 影片" src={`https://www.youtube.com/embed/${youtubeId}?start=${fallbackStart}&autoplay=${fallbackStart ? 1 : 0}&rel=0`}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen />
      </div>
    );
  }
  return <div className="player-frame" ref={hostRef} />;
}

function FilePlayer({ url, poster, seekTo, onTime, onDuration, onEnded, onFail }) {
  const ref = useRef(null);
  useEffect(() => {
    const v = ref.current;
    if (!v || !seekTo) return;
    // 從頭開始且還沒要播放時不跳轉：一跳轉瀏覽器就會收掉封面圖
    const go = () => { if (seekTo.t || seekTo.n > 0) v.currentTime = seekTo.t || 0; if (seekTo.n > 0) v.play().catch(() => {}); };
    if (v.readyState >= 1) go(); else v.addEventListener('loadedmetadata', go, { once: true });
  }, [seekTo]);
  return (
    <div className="player-frame">
      <video ref={ref} src={url} poster={poster} controls preload="metadata" playsInline
        onLoadedMetadata={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d) && d > 0) onDuration?.(d); }}
        onTimeUpdate={(e) => onTime?.(e.currentTarget.currentTime)}
        onEnded={() => onEnded?.()}
        onError={() => onFail?.()} />
    </div>
  );
}

const RATES = [1, 1.5, 2, 4, 8];

function TranscriptPlayer({ segments, durationSec, seekTo, onTime, onEnded, notice }) {
  const duration = useMemo(() => Math.max(durationSec || 0, segments.length ? segments[segments.length - 1].endSec : 0, 1), [durationSec, segments]);
  const [t, setT] = useState(seekTo?.t || 0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const tRef = useRef(t);
  tRef.current = t;
  const cb = useRef({ onTime, onEnded });
  cb.current = { onTime, onEnded };

  useEffect(() => {
    if (!seekTo) return;
    setT(Math.min(seekTo.t || 0, duration));
    if (seekTo.n > 0) setPlaying(true);
  }, [seekTo, duration]);

  useEffect(() => {
    if (!playing) return undefined;
    let last = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      const dt = ((now - last) / 1000) * rate;
      last = now;
      const next = Math.min(tRef.current + dt, duration);
      setT(next);
      cb.current.onTime?.(next, { rate });
      if (next >= duration) { setPlaying(false); cb.current.onEnded?.(); }
    }, 250);
    return () => clearInterval(id);
  }, [playing, rate, duration]);

  const current = segments.find((s) => t >= s.startSec && t < s.endSec) || null;
  const toggle = () => { if (t >= duration) setT(0); setPlaying((p) => !p); };

  return (
    <div className="player-frame transcript-player" tabIndex={0}
      onKeyDown={(e) => { if (e.key === ' ' || e.key === 'k') { e.preventDefault(); toggle(); } if (e.key === 'ArrowRight') setT((x) => Math.min(x + 5, duration)); if (e.key === 'ArrowLeft') setT((x) => Math.max(x - 5, 0)); }}>
      <div className="tp-badge">{notice || '逐字稿示範影片（無影音檔，依時間軸播放字幕）'}</div>
      <div className="tp-caption" aria-live="polite">
        {current ? current.text : <span className="muted">{t >= duration - 0.5 ? '已播放完畢，按 ▶ 重新播放' : t < (segments[0]?.startSec || 0) ? '影片即將開始…' : '（這段沒有講述內容）'}</span>}
      </div>
      <div className="tp-controls">
        <button type="button" className="tp-btn" onClick={toggle} aria-label={playing ? '暫停' : '播放'}>{playing ? '❚❚' : '▶'}</button>
        <span className="tp-time">{fmtSec(t)} / {fmtSec(duration)}</span>
        <input className="tp-range" type="range" min={0} max={Math.floor(duration)} step={1} value={Math.floor(t)} aria-label="播放位置"
          onChange={(e) => setT(Number(e.target.value))} />
        <select className="tp-rate" value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label="播放速度">
          {RATES.map((r) => <option key={r} value={r}>{r}x</option>)}
        </select>
      </div>
    </div>
  );
}

/** 後端給的網址以 / 開頭；部署在子路徑（GitHub Pages）時要補上網站路徑 */
const withBase = (url) => (url && url.startsWith('/') ? `${import.meta.env.BASE_URL}${url.slice(1)}` : url);

export default function Player({ video, segments, seekTo, onTime, onDuration, onEnded }) {
  const [fileFailed, setFileFailed] = useState(false);
  useEffect(() => { setFileFailed(false); }, [video?._id]);
  if (!video) return <div className="player-frame player-empty">請從右側清單選擇影片</div>;
  const pb = video.playback || { kind: 'transcript' };
  if (pb.kind === 'youtube') {
    return <YoutubePlayer key={video._id} youtubeId={pb.youtubeId} seekTo={seekTo} onTime={onTime} onDuration={onDuration} onEnded={onEnded} />;
  }
  if (pb.kind === 'file' && !fileFailed) {
    return <FilePlayer key={video._id} url={withBase(pb.url)} poster={pb.poster ? withBase(pb.poster) : undefined} seekTo={seekTo} onTime={onTime} onDuration={onDuration} onEnded={onEnded} onFail={() => setFileFailed(true)} />;
  }
  return (
    <TranscriptPlayer key={video._id} segments={segments || []} durationSec={video.durationSec} seekTo={seekTo} onTime={onTime} onEnded={onEnded}
      notice={pb.kind === 'file' ? '影片檔無法在此瀏覽器播放，已改用逐字稿模式' : undefined} />
  );
}
