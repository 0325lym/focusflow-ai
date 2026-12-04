/**
 * 短片審核（三步驟）：① 選擇待審短片 → ② 觀看成品並對照腳本與證據 → ③ 通過或退回（退回需選理由，「其他」需填說明）。
 * 送出時帶 generationVersion，若成品已換代（STALE）或已被他人處理（CONFLICT）會提示重新載入。
 */
import { useEffect, useState } from 'react';
import { get, post, qs } from '../../api';
import { PageHeader, useAsync, Loading, ErrorBox, Badge, Empty, Tabs, fmtRelative, fmtSec, useToast } from '../../ui';
import { ASSET_STATUS, REVIEW_STATUS, REASON_LABEL } from './ShortScripts';

function Stepper({ step }) {
  const steps = ['選擇短片', '觀看並核對', '審核決定'];
  return (
    <ol className="stepper">
      {steps.map((s, i) => (
        <li key={s} className={i + 1 === step ? 'current' : i + 1 < step ? 'done' : ''}>
          <span className="step-no">{i + 1 < step ? '✓' : i + 1}</span><span>{s}</span>
        </li>
      ))}
    </ol>
  );
}

function AssetPlayer({ asset }) {
  const [failed, setFailed] = useState(false);
  const pb = asset.playback || {};
  if (pb.kind === 'youtube') return <iframe className="short-video" title={asset.title} src={`https://www.youtube.com/embed/${pb.youtubeId}?rel=0`} allowFullScreen />;
  if (pb.kind === 'file' && !failed) return <video className="short-video" src={pb.url} controls playsInline onError={() => setFailed(true)} />;
  return <div className="short-video short-fallback">{pb.kind === 'file' ? '瀏覽器無法播放此檔案（格式不支援或為測試檔），請下載後檢查。' : '成品尚未可播放'}{pb.url && <a href={pb.url} download>下載成品檔</a>}</div>;
}

export default function ShortReview() {
  const toast = useToast();
  const [view, setView] = useState('pending');
  const list = useAsync(() => get(`/shorts/review${qs({ status: view })}`), [view]);
  const reasons = useAsync(() => get('/shorts/reasons'), []);
  const [step, setStep] = useState(1);
  const [asset, setAsset] = useState(null);
  const [script, setScript] = useState(null);
  const [decision, setDecision] = useState('');
  const [picked, setPicked] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 修改決定或理由後清除先前的驗證錯誤
  useEffect(() => { setError(''); }, [decision, picked]);

  useEffect(() => {
    if (!asset) { setScript(null); return; }
    get(`/short-scripts/${asset.sourceScriptId}`).then(setScript).catch(() => setScript(null));
  }, [asset]);

  const choose = (a) => { setAsset(a); setDecision(''); setPicked({}); setError(''); setStep(2); };
  const reset = () => { setAsset(null); setStep(1); setDecision(''); setPicked({}); setError(''); list.reload({ silent: true }); };

  const submit = async () => {
    setError('');
    const rs = Object.entries(picked).filter(([, v]) => v.on).map(([code, v]) => ({ code, note: v.note || '' }));
    if (decision === 'reject') {
      if (!rs.length) { setError('退回時至少選擇一項理由'); return; }
      if (rs.some((r) => r.code === 'other' && !r.note.trim())) { setError('勾選「其他」時必須填寫說明'); return; }
    }
    setBusy(true);
    try {
      const r = await post(`/shorts/${asset._id}/review`, { decision, generationVersion: asset.generationVersion, reasons: decision === 'reject' ? rs : [] });
      if (decision === 'approve') toast.success(r.published ? '審核通過，短片已上架到學生短片牆' : '審核通過，YouTube 上傳完成後會自動上架');
      else toast.success('已退回，腳本回到「要求修改」並通知負責教師');
      reset();
    } catch (e) {
      if (e.code === 'SHORT_ASSET_REVIEW_STALE' || e.code === 'SHORT_ASSET_REVIEW_CONFLICT') {
        toast.error(`${e.message}，已重新載入待審清單`);
        reset();
      } else setError(e.message);
    } finally { setBusy(false); }
  };

  const publish = async (a) => {
    try { await post(`/shorts/${a._id}/publish`); toast.success('已上架'); list.reload({ silent: true }); } catch (e) { toast.error(e); }
  };

  const version = script?.versions?.find((v) => v.versionNo === asset?.sourceVersionNo) || script?.versions?.at(-1);

  return (
    <div className="page">
      <PageHeader title="短片審核" subtitle="確認成品內容正確、標示完整後才會出現在學生的短片牆" />
      <Stepper step={step} />
      {step === 1 && (
        <div className="card">
          <Tabs value={view} onChange={setView} tabs={[{ value: 'pending', label: '待審核' }, { value: 'all', label: '全部紀錄' }]} />
          <ErrorBox error={list.error} onRetry={list.reload} />
          {list.loading ? <Loading /> : !list.data?.length ? (
            <Empty icon="✅" title={view === 'pending' ? '沒有待審核的短片' : '還沒有任何成品'}>在「短影音腳本」上傳成品後會出現在這裡。</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>短片</th><th>課程</th><th>代數</th><th>狀態</th><th>YouTube</th><th>更新</th><th /></tr></thead>
                <tbody>
                  {list.data.map((a) => (
                    <tr key={a._id}>
                      <td><div className="strong">{a.title}</div><div className="muted small">腳本主題：{a.scriptTopic}</div></td>
                      <td className="small">{a.courseTitle}</td>
                      <td>第 {a.generationVersion} 代</td>
                      <td><Badge tone={ASSET_STATUS[a.status]?.[0]}>{ASSET_STATUS[a.status]?.[1]}</Badge> <Badge tone={REVIEW_STATUS[a.reviewStatus]?.[0]}>{REVIEW_STATUS[a.reviewStatus]?.[1]}</Badge></td>
                      <td className="small">{a.youtubeUpload?.status === 'uploaded' ? '已上傳' : a.youtubeUpload?.status === 'uploading' ? '上傳中' : a.youtubeUpload?.status === 'failed' ? <span className="text-danger">失敗</span> : '—'}</td>
                      <td className="muted small nowrap">{fmtRelative(a.updatedAt)}</td>
                      <td className="right nowrap">
                        {a.status === 'draft' && a.reviewStatus === 'pending' && <button type="button" className="btn btn-sm btn-primary" onClick={() => choose(a)}>開始審核</button>}
                        {a.status === 'draft' && a.reviewStatus === 'approved' && <button type="button" className="btn btn-sm" onClick={() => publish(a)}>上架</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {step >= 2 && asset && (
        <div className="grid-review">
          <div className="card stack">
            <div className="strong">{asset.title}</div>
            <AssetPlayer asset={asset} />
            <div className="muted small">{asset.courseTitle}・第 {asset.generationVersion} 代・腳本第 {asset.sourceVersionNo} 版</div>
            <div className="small">
              {asset.disclosure?.aiDisclosureConfirmed ? '✅' : '❌'} AI 生成內容標示　{asset.disclosure?.consentConfirmed ? '✅' : '❌'} 數位分身書面同意
            </div>
            {asset.description && <p className="small pre-wrap">{asset.description}</p>}
          </div>
          <div className="card stack">
            {step === 2 && (
              <>
                <h2>對照腳本</h2>
                {!version ? <Loading /> : (
                  <>
                    <div className="hook">🎬 {version.payload.hook}</div>
                    <ol className="beat-list">
                      {version.payload.beats.map((b) => (
                        <li key={b.beatNo}><span className="strong">{b.label}</span>：{b.narration} {(b.citations || []).map((c) => <span key={c} className="ev-code">{c}</span>)}</li>
                      ))}
                    </ol>
                    <details>
                      <summary className="strong">證據片段（{script.evidence.length}）</summary>
                      <div className="stack">
                        {script.evidence.map((e) => <div key={e.code} className="small"><span className="ev-code">{e.code}</span> {e.videoTitle} {fmtSec(e.startSec)}：{e.rawText}</div>)}
                      </div>
                    </details>
                  </>
                )}
                <div className="row between">
                  <button type="button" className="btn" onClick={reset}>← 返回清單</button>
                  <button type="button" className="btn btn-primary" onClick={() => setStep(3)}>下一步：審核決定 →</button>
                </div>
              </>
            )}
            {step === 3 && (
              <>
                <h2>審核決定</h2>
                <div className="radio-cards">
                  <label className={`radio-card${decision === 'approve' ? ' active' : ''}`}>
                    <input type="radio" name="decision" checked={decision === 'approve'} onChange={() => setDecision('approve')} />
                    <span className="strong">✅ 通過</span><span className="small muted">內容正確、標示完整，可以上架給學生</span>
                  </label>
                  <label className={`radio-card${decision === 'reject' ? ' active' : ''}`}>
                    <input type="radio" name="decision" checked={decision === 'reject'} onChange={() => setDecision('reject')} />
                    <span className="strong">↩️ 退回修改</span><span className="small muted">腳本回到「要求修改」，負責教師會收到通知</span>
                  </label>
                </div>
                {decision === 'reject' && reasons.data && (
                  <fieldset className="reasons">
                    <legend className="strong">退回理由（可複選）</legend>
                    {Object.entries(reasons.data).map(([code, label]) => (
                      <div key={code} className="reason">
                        <label className="check"><input type="checkbox" checked={!!picked[code]?.on} onChange={(e) => setPicked({ ...picked, [code]: { ...picked[code], on: e.target.checked } })} /> {label || REASON_LABEL[code]}</label>
                        {picked[code]?.on && (
                          <input className="input input-sm" placeholder={code === 'other' ? '請說明（必填）' : '補充說明（選填）'} value={picked[code]?.note || ''} maxLength={500}
                            onChange={(e) => setPicked({ ...picked, [code]: { ...picked[code], note: e.target.value } })} />
                        )}
                      </div>
                    ))}
                    <div className="muted small">勾選「內容不正確」時，腳本會以「重新檢索證據」方式修改；其餘理由以「敘事調整」處理。</div>
                  </fieldset>
                )}
                {error && <div className="alert alert-error" role="alert">{error}</div>}
                <div className="row between">
                  <button type="button" className="btn" onClick={() => setStep(2)}>← 上一步</button>
                  <button type="button" className={`btn ${decision === 'reject' ? 'btn-danger' : 'btn-primary'}`} disabled={!decision || busy} onClick={submit}>{busy ? '送出中…' : '送出審核結果'}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
