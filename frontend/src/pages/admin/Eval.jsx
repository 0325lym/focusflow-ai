import { Fragment, useEffect, useState } from 'react';
import { get, post } from '../../api';
import { PageHeader, Loading, ErrorBox, StatCard, Badge, ProgressBar, Empty, fmtDateTime, fmtSec, useToast } from '../../ui';

const TYPE_LABEL = { fact: '事實題', cross: '跨片段歸納', negative: '負向題' };
const TYPE_TONE = { fact: 'blue', cross: 'violet', negative: 'gray' };
const DIM_LABEL = [
  ['correctness', '正確性'], ['faithfulness', '忠實性'], ['completeness', '完整性'],
  ['citation', '引用與時間戳'], ['clarity', '清晰度'], ['refusal', '拒答恰當性'],
];
const pct = (x) => (x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`);
const ms = (x) => {
  if (x === null || x === undefined) return '—';
  return x < 100 ? `${x < 1 ? '<1' : Math.round(x)} 毫秒` : `${(x / 1000).toFixed(x < 10000 ? 2 : 1)} 秒`;
};

function providerText(s) {
  if (!s) return '';
  return s.answerModel ? `Gemini（${s.answerModel}）` : '本機模板（不呼叫 AI）';
}

/** 這一題有沒有問題：給「只看有問題的」篩選 */
function isProblem(it) {
  if (it.status === 'failed') return true;
  if (it.type === 'negative') return !it.correctRefusal;
  return it.falseRefusal || !it.hit3 || it.coverage < 1 || (it.judge && it.judge.fatal);
}

function ItemResult({ it }) {
  if (it.status === 'failed') return <Badge tone="red" title={it.error}>執行失敗</Badge>;
  if (it.type === 'negative') return it.correctRefusal ? <Badge tone="green">正確拒答</Badge> : <Badge tone="red">未拒答</Badge>;
  return (
    <span className="eval-badges">
      {it.falseRefusal ? <Badge tone="red">誤拒</Badge> : null}
      <Badge tone={it.hit3 ? 'green' : 'amber'} title="預期片段是否排進檢索前 3 名">Top-3 {it.hit3 ? '✓' : '✗'}</Badge>
      {!it.falseRefusal && (
        <Badge tone={it.coverage === 1 ? 'green' : it.coverage > 0 ? 'amber' : 'red'} title="引用是否落在預期位置">
          引用 {it.type === 'cross' ? `${Math.round(it.coverage * 100)}%` : it.coverage === 1 ? '✓' : '✗'}
        </Badge>
      )}
    </span>
  );
}

function ItemDetail({ it }) {
  return (
    <div className="eval-detail">
      {it.status === 'failed' ? <p className="muted">錯誤：{it.error}</p> : <p className="eval-answer">{it.answer}</p>}
      {it.expect?.length > 0 && (
        <p className="muted small">預期位置：{it.expect.map((e) => `${e.video}（含「${e.any.join('／')}」）`).join('、')}</p>
      )}
      {it.cited?.length > 0 && (
        <div>
          <div className="small strong">引用的片段</div>
          <ul className="eval-list">
            {it.cited.map((c, i) => (
              <li key={i}><Badge tone="gray">{c.videoKey || '—'}</Badge> {c.videoTitle}・{fmtSec(c.startSec)}–{fmtSec(c.endSec)}　<span className="muted">{c.text}</span></li>
            ))}
          </ul>
        </div>
      )}
      {it.top3?.length > 0 && (
        <div>
          <div className="small strong">檢索前 3 名</div>
          <ul className="eval-list">
            {it.top3.map((c, i) => (
              <li key={i}>#{i + 1} <Badge tone="gray">{c.videoKey || '—'}</Badge> 總分 {c.rank}（cos {c.cos}＋關鍵詞 {c.lexical}）<span className="muted">{c.text}</span></li>
            ))}
          </ul>
        </div>
      )}
      {it.judge && (
        <p className="small">
          AI 評審：{DIM_LABEL.filter(([k]) => it.judge[k] !== undefined).map(([k, l]) => `${l} ${it.judge[k]}`).join('、')}
          {it.judge.fatal ? <Badge tone="red">致命錯誤</Badge> : null}
          <span className="muted">　{it.judge.reason}</span>
        </p>
      )}
      {it.judgeError && <p className="small muted">AI 評審失敗：{it.judgeError}</p>}
    </div>
  );
}

function RunView({ run }) {
  const [filter, setFilter] = useState('all');
  const [open, setOpen] = useState(null);
  const s = run.summary;
  const items = run.items || [];
  const shown = items.filter((it) => (filter === 'all' ? true : filter === 'problem' ? isProblem(it) : it.type === filter));
  const st = run.settings || {};
  return (
    <>
      <div className="card">
        <div className="card-head">
          <h2>{fmtDateTime(run.startedAt)} 的評測</h2>
          {run.status === 'running' && <Badge tone="blue">執行中</Badge>}
          {run.status === 'completed' && <Badge tone="green">完成</Badge>}
          {run.status === 'failed' && <Badge tone="red" title={run.error}>中斷</Badge>}
        </div>
        <div className="kv-grid">
          <div><span className="muted">題庫</span> 第 {st.bankVersion} 版・{st.total} 題</div>
          <div><span className="muted">回答方式</span> {providerText(st)}</div>
          <div><span className="muted">向量模型</span> {st.embedding?.model}（{st.embedding?.dims} 維）</div>
          <div><span className="muted">檢索</span> Top-{st.topK}・FAQ 快取關閉</div>
          <div><span className="muted">AI 評審</span> {st.judge ? `開啟（${st.judgeModel}，以完整逐字稿為參考）` : st.judgeRequested ? '關閉：沒有設定 Gemini 金鑰' : '關閉'}</div>
        </div>
        {run.status === 'running' && (
          <div className="eval-progress">
            <ProgressBar value={((run.progress?.done || 0) / (run.progress?.total || 1)) * 100} label="評測進度" />
            <span className="muted small">{run.progress?.done || 0} / {run.progress?.total || 0} 題{run.progress?.waitingUntil && new Date(run.progress.waitingUntil) > new Date() ? `・Gemini 每分鐘次數已達上限，${Math.ceil((new Date(run.progress.waitingUntil) - new Date()) / 1000)} 秒後自動繼續` : ''}</span>
          </div>
        )}
        {run.status === 'failed' && <p className="error-text">{run.error}{s ? `（只完成 ${items.length} 題，以下數字只計算這些題目）` : ''}</p>}
        {s?.failed > 0 && <p className="error-text">有 {s.failed} 題執行失敗，沒有列入以下數字，建議重新評測。</p>}
      </div>

      {s && (
        <>
          <div className="stat-grid">
            <StatCard label="Top-1 檢索命中率" value={pct(s.hit1Rate)} hint="預期片段就排第 1 名（比 Top-3 嚴格）" icon="🥇" />
            <StatCard label="Top-3 檢索命中率" value={pct(s.hit3Rate)} hint="有答案的題目，預期片段排進前 3 名" icon="🎯" />
            <StatCard label="引用正確率" value={pct(s.citeAccuracy)} hint="回答引用到預期的影片片段" icon="📎" tone="green" />
            <StatCard label="負向題正確拒答" value={pct(s.correctRefusalRate)} hint="教材沒講的題目不硬答" icon="🛑" tone="amber" />
            <StatCard label="誤拒率" value={pct(s.falseRefusalRate)} hint="有答案卻回答資料不足（越低越好）" icon="↩️" />
            <StatCard label="跨片段涵蓋率" value={pct(s.crossCoverage)} hint="歸納題引用到幾成的預期位置" icon="🧩" tone="violet" />
            <StatCard label="平均回應時間" value={ms(s.avgLatencyMs)} hint={`p95：${ms(s.p95LatencyMs)}`} icon="⏱️" />
          </div>
          {s.judge ? (
            <div className="card">
              <div className="card-head"><h2>AI 評審分數（1～5）</h2><span className="muted small">{s.judge.n} 題・六項等權重</span></div>
              <div className="eval-judge">
                <div className="eval-score"><span className="eval-score-num">{s.judge.weighted?.toFixed(2)}</span><span className="muted"> / 5 加權分數</span></div>
                <div className="eval-score"><span className={`eval-score-num ${s.judge.fatal ? 'bad' : ''}`}>{s.judge.fatal}</span><span className="muted"> 題致命錯誤</span></div>
                <div className="eval-dims">
                  {DIM_LABEL.map(([k, l]) => (
                    <div key={k} className="eval-dim"><span>{l}</span><ProgressBar value={((s.judge[k] || 0) / 5) * 100} label={l} /><span className="strong">{s.judge[k]?.toFixed(2)}</span></div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <p className="muted small">這次沒有 AI 評審分數：本機版設定 Gemini 金鑰後執行，會另外以完整逐字稿為參考，評正確性、忠實性、完整性、清晰度與致命錯誤。</p>
          )}
          <div className="card">
            <div className="card-head"><h2>依題型</h2></div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>題型</th><th>題數</th><th>Top-1 命中</th><th>Top-3 命中</th><th>引用正確</th><th>誤拒</th><th>正確拒答</th></tr></thead>
                <tbody>
                  {['fact', 'cross', 'negative'].map((t) => {
                    const b = s.byType?.[t] || {};
                    return (
                      <tr key={t}>
                        <td><Badge tone={TYPE_TONE[t]}>{TYPE_LABEL[t]}</Badge></td><td>{b.n ?? 0}</td>
                        <td>{t === 'negative' ? '—' : pct(b.hit1Rate)}</td><td>{t === 'negative' ? '—' : pct(b.hit3Rate)}</td><td>{t === 'negative' ? '—' : pct(b.citeAccuracy)}</td>
                        <td>{t === 'negative' ? '—' : pct(b.falseRefusalRate)}</td><td>{t === 'negative' ? pct(b.correctRefusalRate) : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {items.length > 0 && (
        <div className="card">
          <div className="card-head"><h2>逐題結果</h2><span className="muted small">點一題看回答、引用與檢索分數</span></div>
          <div className="tabs">
            {[['all', '全部'], ['fact', '事實題'], ['cross', '跨片段歸納'], ['negative', '負向題'], ['problem', '只看有問題的']].map(([k, l]) => (
              <button key={k} type="button" className={`tab ${filter === k ? 'active' : ''}`} onClick={() => setFilter(k)}>
                {l}<span className="tab-count">{k === 'all' ? items.length : k === 'problem' ? items.filter(isProblem).length : items.filter((it) => it.type === k).length}</span>
              </button>
            ))}
          </div>
          <div className="table-wrap">
            <table className="table eval-table">
              <thead><tr><th>題號</th><th>題型</th><th>問題</th><th>結果</th><th>AI 評分</th><th>時間</th></tr></thead>
              <tbody>
                {shown.map((it) => (
                  <Fragment key={it.id}>
                    <tr className="clickable" onClick={() => setOpen(open === it.id ? null : it.id)} aria-expanded={open === it.id}>
                      <td className="nowrap">{it.id}</td>
                      <td><Badge tone={TYPE_TONE[it.type]}>{TYPE_LABEL[it.type]}</Badge></td>
                      <td>{it.q}</td>
                      <td><ItemResult it={it} /></td>
                      <td className="nowrap">{it.judge ? `${((it.judge.correctness + it.judge.faithfulness + it.judge.completeness + it.judge.clarity + it.citeScore + it.refusalScore) / 6).toFixed(1)}${it.judge.fatal ? ' ⚠' : ''}` : '—'}</td>
                      <td className="nowrap">{ms(it.latencyMs)}</td>
                    </tr>
                    {open === it.id && <tr className="eval-open"><td colSpan={6}><ItemDetail it={it} /></td></tr>}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

export default function AdminEval() {
  const toast = useToast();
  const [runs, setRuns] = useState(null);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [run, setRun] = useState(null);
  const [starting, setStarting] = useState(false);

  const loadRuns = async () => {
    try {
      const d = await get('/admin/eval/runs');
      setRuns(d.runs);
      setSelected((cur) => cur || d.runs[0]?._id || null);
    } catch (e) { setError(e); }
  };
  useEffect(() => { loadRuns(); }, []);

  // 選中的評測：載入逐題結果；執行中每秒更新一次
  useEffect(() => {
    if (!selected) { setRun(null); return undefined; }
    let stop = false;
    let timer = null;
    const tick = async () => {
      try {
        const d = await get(`/admin/eval/runs/${selected}`);
        if (stop) return;
        setRun(d.run);
        if (d.run.status === 'running') timer = setTimeout(tick, 1000);
        else loadRuns();
      } catch (e) { if (!stop) setError(e); }
    };
    tick();
    return () => { stop = true; clearTimeout(timer); };
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setStarting(true);
    try {
      const d = await post('/admin/eval/runs', { judge: true });
      setSelected(d.run._id);
      await loadRuns();
    } catch (e) { toast.error(e); } finally { setStarting(false); }
  };

  const running = runs?.some((r) => r.status === 'running') || run?.status === 'running';
  return (
    <div className="page">
      <PageHeader
        title="AI 回答評測"
        subtitle="用固定 50 題題庫（事實題、跨片段歸納題、教材沒講的負向題）對示範課程逐題提問，計算檢索命中、引用正確與拒答表現。評測不寫入任何提問紀錄，結果與設定一起保存、可重現。"
        actions={<button type="button" className="btn btn-primary" onClick={start} disabled={starting || running}>{running ? '評測執行中…' : '▶ 一鍵評測'}</button>}
      />
      {error && <ErrorBox error={error} />}
      {!runs && !error && <Loading />}
      {runs && !runs.length && <Empty icon="🧪" title="還沒有評測紀錄">按右上角「一鍵評測」開始。本機模板模式大約幾秒；使用 Gemini 並開啟 AI 評審時約需 6 分鐘，期間請不要另外提問（共用每分鐘的 Gemini 額度）。</Empty>}
      {runs && runs.length > 1 && (
        <div className="eval-history">
          {runs.map((r) => (
            <button key={r._id} type="button" className={`eval-run ${selected === r._id ? 'active' : ''}`} onClick={() => setSelected(r._id)}>
              <span>{fmtDateTime(r.startedAt)}</span>
              <span className="muted small">{r.settings?.answerModel ? 'Gemini' : '本機模板'}{r.summary ? `・引用 ${pct(r.summary.citeAccuracy)}` : r.status === 'running' ? '・執行中' : ''}{r.summary?.judge ? `・${r.summary.judge.weighted.toFixed(2)} 分` : ''}</span>
            </button>
          ))}
        </div>
      )}
      {run && <RunView run={run} />}
    </div>
  );
}
