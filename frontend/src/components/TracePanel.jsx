/**
 * 檢索過程面板：顯示這則回答是怎麼找到的。
 * 關鍵詞 → 每個候選片段的 cosine 相似度、關鍵詞命中率與總分 → 哪幾段被採用。
 */
import { useState } from 'react';
import { fmtSec } from '../ui';

const SHOW_FIRST = 5;
const fmt = (x) => (typeof x === 'number' ? x.toFixed(2).replace(/^0\./, '.').replace(/^-0\./, '-.') : '—');

function Candidate({ c, i, termCount, onJump }) {
  const cosPct = Math.max(0, Math.min(1, c.cos)) * 100;
  return (
    <button type="button" className={`trace-row${c.used ? ' used' : ''}`} onClick={() => onJump?.(c)} title={`跳到 ${fmtSec(c.startSec)}`}>
      <span className="trace-rank">{i + 1}</span>
      <span className="trace-main">
        <span className="trace-src">
          <span className="trace-title">{c.videoTitle}</span>
          <span className="trace-time">{fmtSec(c.startSec)}</span>
          {c.used && <span className="trace-used" title="回答引用了這個片段">✓ 採用</span>}
        </span>
        <span className="trace-preview">{c.preview}…</span>
        <span className="trace-metrics">
          <span className="trace-metric" title="問題向量與片段向量的 cosine 相似度">
            cosine {fmt(c.cos)}
            <span className="trace-bar"><span style={{ width: `${cosPct}%` }} /></span>
          </span>
          <span className="trace-metric" title={c.matchedTerms.length ? `命中：${c.matchedTerms.join('、')}` : '沒有命中關鍵詞'}>
            命中 {c.matchedTerms.length}/{termCount}
          </span>
          <span className="trace-metric strong" title="總分 = cosine + 0.3 × 命中率">總分 {fmt(c.rank)}</span>
        </span>
      </span>
    </button>
  );
}

export default function TracePanel({ trace, onJump }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  if (!trace) return null;
  const cands = trace.candidates || [];
  const shown = all ? cands : cands.slice(0, SHOW_FIRST);
  return (
    <div className="trace">
      <button type="button" className="link-btn trace-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? '收合檢索過程' : '🔍 檢索過程'}
      </button>
      {open && (
        <div className="trace-body">
          {trace.mode === 'faq' ? (
            <p className="small">
              與快取問題「{trace.faq?.matchedQuestion}」的相似度 <b>{trace.faq?.similarity}</b> ≥ 門檻 <b>{trace.faq?.threshold}</b>，
              直接使用快取答案，不重新檢索。
            </p>
          ) : (
            <>
              <div className="trace-line">
                <span className="muted">實際檢索句：</span>{trace.retrievalQuery}
                {trace.contextualized && <span className="muted small">（追問，已補上前一題主題）</span>}
              </div>
              <div className="trace-line">
                <span className="muted">關鍵詞：</span>
                {trace.terms.length ? trace.terms.map((w) => <span key={w} className="chip static trace-chip">{w}</span>) : <span className="muted">（沒有抽出關鍵詞）</span>}
              </div>
              <div className="trace-line muted small">
                向量：{trace.embedding?.model}・{trace.embedding?.dims} 維　從 {trace.candidateCount} 個片段取前 {Math.min(trace.topK, cands.length)} 名
              </div>
              <div className="trace-formula">總分 = cosine 相似度 + {trace.lexicalWeight} × 關鍵詞命中率</div>
              <div className="trace-list">
                {shown.map((c, i) => <Candidate key={c.segmentId} c={c} i={i} termCount={trace.terms.length} onJump={onJump} />)}
              </div>
              {cands.length > SHOW_FIRST && (
                <button type="button" className="link-btn small" onClick={() => setAll((a) => !a)}>
                  {all ? '只顯示前 5 名' : `顯示其餘 ${cands.length - SHOW_FIRST} 名`}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
