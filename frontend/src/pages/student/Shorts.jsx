/** 學生教學短片牆：只列出可閱讀課程中已上架且可播放的短片；游標分頁「載入更多」 */
import { useEffect, useState } from 'react';
import { get, post, qs } from '../../api';
import { PageHeader, Loading, ErrorBox, Empty, Modal, fmtRelative, Spinner } from '../../ui';

function ShortPlayer({ item }) {
  const [failed, setFailed] = useState(false);
  const pb = item.playback || {};
  if (pb.kind === 'youtube') {
    return <iframe className="short-video" title={item.title} src={`https://www.youtube.com/embed/${pb.youtubeId}?autoplay=1&rel=0`} allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen />;
  }
  if (pb.kind === 'file' && !failed) {
    return <video className="short-video" src={pb.url} controls autoPlay playsInline onError={() => setFailed(true)} />;
  }
  if (pb.kind === 'file') return <div className="short-video short-fallback">此瀏覽器無法播放這支短片（檔案格式不支援或已損毀）</div>;
  return <div className="short-video short-fallback">目前無法播放</div>;
}

export default function ShortsWall() {
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [channelUrl, setChannelUrl] = useState(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(null);

  const load = async (c = null) => {
    setError(null);
    if (c) setMore(true); else setLoading(true);
    try {
      const d = await get(`/youtube/shorts${qs({ cursor: c })}`);
      setItems((xs) => (c ? [...xs, ...d.items.filter((n) => !xs.some((x) => x._id === n._id))] : d.items));
      setCursor(d.nextCursor);
      setChannelUrl(d.channelUrl);
    } catch (e) { setError(e); } finally { setLoading(false); setMore(false); }
  };
  useEffect(() => { load(); }, []);

  const openShort = (it) => {
    setOpen(it);
    post(`/youtube/shorts/${it._id}/view`).catch(() => {});
  };

  return (
    <div className="page">
      <PageHeader title="教學短片" subtitle="老師根據同學們最常問的問題製作的一分鐘重點短片"
        actions={channelUrl && <a className="btn btn-sm" href={channelUrl} target="_blank" rel="noreferrer">前往 YouTube 頻道 ↗</a>} />
      <ErrorBox error={error} onRetry={() => load()} />
      {loading ? <Loading /> : !items.length ? (
        <Empty icon="🎬" title="目前還沒有上架的短片">老師審核通過的短片會出現在這裡。</Empty>
      ) : (
        <>
          <div className="shorts-grid">
            {items.map((it) => (
              <button key={it._id} type="button" className="short-card" onClick={() => openShort(it)}>
                <div className="short-thumb"><span className="short-play" aria-hidden="true">▶</span><span className="short-tag">Shorts</span></div>
                <div className="short-info">
                  <div className="strong two-lines">{it.title}</div>
                  <div className="muted small">{it.courseTitle}・{fmtRelative(it.publishedAt)}</div>
                </div>
              </button>
            ))}
          </div>
          {cursor && (
            <div className="center pad">
              <button type="button" className="btn" onClick={() => load(cursor)} disabled={more}>{more ? <Spinner small /> : '載入更多'}</button>
            </div>
          )}
        </>
      )}
      <Modal open={!!open} onClose={() => setOpen(null)} title={open?.title} size="short">
        {open && (
          <div className="short-modal">
            <ShortPlayer key={open._id} item={open} />
            <div className="muted small">{open.courseTitle}</div>
            {open.description && <p className="pre-wrap">{open.description}</p>}
            <div className="muted small">本片含 AI 生成內容，已經過授課老師審核。</div>
          </div>
        )}
      </Modal>
    </div>
  );
}
