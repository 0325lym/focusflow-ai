/**
 * 提問熱區：影片各時段被學生提問引用的次數，顏色越深越多人問。
 * 點一下跳到該時段；教師／管理員點選後另外列出該段學生問了什麼（不含學生身分）。
 */
import { useEffect, useState } from 'react';
import { fmtSec, fmtRelative } from '../ui';

export default function HeatStrip({ data, error, current = 0, onSeek, manage = false }) {
  const [selected, setSelected] = useState(null);
  useEffect(() => { setSelected(null); }, [data]);

  if (error) return <div className="heat muted small">提問熱區暫時無法載入</div>;
  if (!data) return <div className="heat heat-loading" aria-hidden="true" />;

  const { bins, max, total, durationSec } = data;
  const sel = selected === null ? null : bins[selected];
  const markerPct = durationSec ? Math.min(100, (current / durationSec) * 100) : 0;
  return (
    <div className="heat">
      <div className="heat-head">
        <span className="strong small">🔥 提問熱區</span>
        <span className="muted small">
          {total ? `共 ${total} 題提問引用這支影片${manage ? '，點色塊看學生問了什麼' : '，顏色越深越多同學問'}` : '還沒有學生針對這支影片提問'}
        </span>
      </div>
      {total > 0 && (
        <div className="heat-track" role="group" aria-label="提問熱區">
          {bins.map((b, i) => {
            const alpha = max ? 0.08 + 0.92 * (b.count / max) : 0.08;
            return (
              <button key={b.startSec} type="button"
                className={`heat-bin${selected === i ? ' selected' : ''}${b.count ? '' : ' empty'}`}
                style={{ background: `rgba(79, 70, 229, ${alpha})` }}
                title={`${fmtSec(b.startSec)}–${fmtSec(b.endSec)}・被問 ${b.count} 次`}
                aria-label={`${fmtSec(b.startSec)} 到 ${fmtSec(b.endSec)}，被問 ${b.count} 次`}
                onClick={() => { onSeek?.(b.startSec); if (manage) setSelected(i); }} />
            );
          })}
          <span className="heat-marker" style={{ left: `${markerPct}%` }} aria-hidden="true" />
        </div>
      )}
      {manage && sel && (
        <div className="heat-questions">
          <div className="small strong">{fmtSec(sel.startSec)}–{fmtSec(sel.endSec)}・學生問了 {sel.count} 次</div>
          {!sel.questions?.length ? <div className="muted small">這段沒有學生提問</div> : (
            <ul>
              {sel.questions.map((q, i) => (
                <li key={`${q.askedAt}-${i}`}><span>{q.question}</span><span className="muted small">{fmtRelative(q.askedAt)}</span></li>
              ))}
              {sel.count > sel.questions.length && <li className="muted small">…另有 {sel.count - sel.questions.length} 題</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
