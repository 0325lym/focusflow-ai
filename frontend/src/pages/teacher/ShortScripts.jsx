/**
 * 短影音腳本（學習飛輪）：① 由學生提問聚類出候選主題 → ② 凍結證據（E1…En）→ ③ 生成 8 段腳本（引用須對應證據）
 * → 要求修改／重新生成／放棄 → ④ 上傳成品（需勾選 AI 揭露與數位分身同意）→ 送審。
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get, post, patch, postForm, qs } from '../../api';
import { useAuth } from '../../auth';
import {
  PageHeader, useAsync, Loading, ErrorBox, Badge, Tabs, Modal, Field, Empty, fmtSec, fmtRelative, fmtDateTime, copyText, useToast, useInterval, Spinner,
} from '../../ui';

export const SCRIPT_STATUS = {
  evidence_ready: ['amber', '證據已凍結・待生成'], generated: ['blue', '已生成・待製作'], changes_requested: ['violet', '要求修改'],
  approved: ['green', '已核准上架'], dismissed: ['gray', '已放棄'],
};
export const ASSET_STATUS = { draft: ['gray', '未上架'], ready: ['blue', '待上架'], published: ['green', '已上架'], archived: ['gray', '已封存'] };
export const REASON_LABEL = { contentIncorrect: '內容不正確', audioIssue: '聲音問題', visualQuality: '畫面品質問題', subtitleIssue: '字幕問題', incomplete: '內容不完整', other: '其他' };
export const REVIEW_STATUS = { pending: ['amber', '待審核'], approved: ['green', '審核通過'], rejected: ['red', '退回'] };

function scriptToText(payload) {
  const lines = [`【${payload.title}】`, `開場：${payload.hook}`, ''];
  for (const b of payload.beats || []) {
    lines.push(`#${b.beatNo} ${b.label}（${b.durationSec} 秒）${b.citations?.length ? ` 引用 ${b.citations.join('、')}` : ''}`);
    lines.push(`旁白：${b.narration}`);
    lines.push(`字幕：${b.subtitle}`);
    lines.push(`畫面：${b.visual}`);
    lines.push('');
  }
  if (payload.disclosure) lines.push(`※ ${payload.disclosure}`);
  return lines.join('\n');
}

function EvidenceList({ evidence }) {
  return (
    <div className="stack">
      {evidence.map((e) => (
        <div key={e.code} className="evidence">
          <div className="row between wrap">
            <span><span className="ev-code">{e.code}</span> <span className="strong">{e.videoTitle}</span> <span className="muted small">{fmtSec(e.startSec)}–{fmtSec(e.endSec)}</span></span>
            {e.expandedFrom && <Badge tone="gray">鄰接片段（補自 {e.expandedFrom}）</Badge>}
          </div>
          <p className="small">{e.rawText}</p>
        </div>
      ))}
    </div>
  );
}

function ScriptView({ script, onChanged }) {
  const toast = useToast();
  const v = script.versions[script.versions.length - 1];
  const [busy, setBusy] = useState('');
  if (!v) return null;
  const p = v.payload;
  const pickMetaphor = async (id) => {
    setBusy('m');
    try { onChanged(await patch(`/short-scripts/${script._id}/metaphor`, { versionNo: v.versionNo, metaphorId: p.selectedMetaphorId === id ? null : id })); } catch (e) { toast.error(e); } finally { setBusy(''); }
  };
  const total = (p.beats || []).reduce((n, b) => n + (b.durationSec || 0), 0);
  return (
    <div className="stack">
      <div className="row between wrap">
        <div>
          <div className="muted small">第 {v.versionNo} 版・{fmtDateTime(v.generatedAt)}・{p.generator}</div>
          <h3 className="script-title">{p.title}</h3>
        </div>
        <button type="button" className="btn btn-sm" onClick={async () => { if (await copyText(scriptToText(p))) toast.success('已複製完整腳本'); }}>📋 複製腳本</button>
      </div>
      <div className="hook">🎬 {p.hook}</div>
      {p.narrativeSettings && (
        <div className="kv-grid small">
          <span>角色</span><span>{p.narrativeSettings.persona}</span>
          <span>語氣</span><span>{p.narrativeSettings.tone}</span>
          <span>受眾</span><span>{p.narrativeSettings.audience}</span>
          <span>格式</span><span>{p.narrativeSettings.format}・目標 {p.narrativeSettings.targetDurationSec} 秒（目前 {total} 秒）</span>
        </div>
      )}
      <div className="table-wrap">
        <table className="table beats">
          <thead><tr><th>#</th><th>段落</th><th>旁白</th><th>字幕</th><th>畫面</th><th>引用</th><th>秒</th></tr></thead>
          <tbody>
            {(p.beats || []).map((b) => (
              <tr key={b.beatNo}>
                <td>{b.beatNo}</td>
                <td className="nowrap strong">{b.label}</td>
                <td>{b.narration}</td>
                <td className="small">{b.subtitle}</td>
                <td className="small muted">{b.visual}</td>
                <td className="nowrap">{(b.citations || []).map((c) => <span key={c} className="ev-code">{c}</span>)}</td>
                <td>{b.durationSec}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.visualMetaphors?.length > 0 && (
        <div>
          <div className="strong">視覺隱喻（選一個作為整支短片的視覺主軸）{busy === 'm' && <Spinner small />}</div>
          <div className="metaphors">
            {p.visualMetaphors.map((m) => (
              <button key={m.id} type="button" className={`metaphor${p.selectedMetaphorId === m.id ? ' active' : ''}`} onClick={() => pickMetaphor(m.id)} aria-pressed={p.selectedMetaphorId === m.id}>
                <span className="strong">{m.title}</span>
                <span className="small muted">{m.description}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {p.disclosure && <div className="alert alert-info compact">※ {p.disclosure}</div>}
      {script.versions.length > 1 && (
        <details>
          <summary className="strong">版本紀錄（{script.versions.length}）</summary>
          <ul className="simple-list">
            {script.versions.map((x) => (
              <li key={x.versionNo}>
                第 {x.versionNo} 版・{fmtDateTime(x.generatedAt)}
                {x.feedback && <div className="note">回饋（{x.feedbackType === 'retrieval' ? '檢索／內容' : '敘事'}{x.rejectedAsAsset ? '・成品退回' : ''}）：{x.feedback}</div>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function AssetPanel({ script, onChanged }) {
  const toast = useToast();
  const { user } = useAuth();
  const assets = useAsync(() => get(`/short-scripts/${script._id}/assets`), [script._id, script.updatedAt]);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [ai, setAi] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fileKey, setFileKey] = useState(0);
  const latest = script.versions[script.versions.length - 1]?.payload;
  useEffect(() => { setTitle((latest?.title || script.topic).slice(0, 90) + ' #Shorts'); setDesc(`本片根據課程「${script.courseTitle}」內容製作。`); }, [script._id]); // eslint-disable-line react-hooks/exhaustive-deps
  const uploading = assets.data?.some((a) => a.youtubeUpload?.status === 'uploading');
  useInterval(() => assets.reload({ silent: true }), 2500, !!uploading);
  const canUpload = ['generated', 'changes_requested'].includes(script.status);
  const current = assets.data?.find((a) => a.status !== 'archived');

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!file) { setError('請選擇成品影片檔'); return; }
    const fd = new FormData();
    fd.append('file', file);
    fd.append('title', title);
    fd.append('description', desc);
    fd.append('aiDisclosureConfirmed', ai ? 'true' : 'false');
    fd.append('consentConfirmed', consent ? 'true' : 'false');
    setBusy(true);
    try {
      await postForm(`/short-scripts/${script._id}/asset`, fd);
      toast.success('成品已上傳，正在上傳 YouTube（不公開），完成後即可送審');
      setFile(null); setFileKey((k) => k + 1); setAi(false); setConsent(false);
      assets.reload({ silent: true });
      onChanged?.();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const retryUpload = async () => {
    try { await post(`/short-scripts/${script._id}/asset/retry-upload`); toast.success('已重新上傳'); assets.reload({ silent: true }); } catch (e) { toast.error(e); }
  };

  return (
    <div className="stack">
      {assets.loading ? <Loading /> : current && (
        <div className="card card-flat">
          <div className="row between wrap">
            <span className="strong">{current.title}</span>
            <span className="row gap-xs">
              <Badge tone={ASSET_STATUS[current.status]?.[0]}>{ASSET_STATUS[current.status]?.[1]}</Badge>
              <Badge tone={REVIEW_STATUS[current.reviewStatus]?.[0]}>{REVIEW_STATUS[current.reviewStatus]?.[1]}</Badge>
              <Badge>第 {current.generationVersion} 代</Badge>
            </span>
          </div>
          <div className="small muted">
            YouTube：{current.youtubeUpload?.status === 'uploaded' ? `已上傳（${current.youtubePrivacyStatus}）${current.youtubeUpload.simulated ? '・模擬' : ''}` : current.youtubeUpload?.status === 'uploading' ? '上傳中…' : current.youtubeUpload?.status === 'failed' ? `失敗：${current.youtubeUpload.error}` : '尚未上傳'}
          </div>
          {current.youtubeUpload?.status === 'failed' && <button type="button" className="btn btn-sm" onClick={retryUpload}>重試上傳 YouTube</button>}
          {current.reviewReasons?.length > 0 && <div className="note">退回原因：{current.reviewReasons.map((r) => REASON_LABEL[r.code] || r.code).join('、')}{current.reviewReasons.some((r) => r.note) && `（${current.reviewReasons.filter((r) => r.note).map((r) => r.note).join('；')}）`}</div>}
          {current.status === 'draft' && current.reviewStatus === 'pending' && <div className="small">成品等待審核，前往 <Link to={`/${user.role}/short-review`}>短片審核</Link>。</div>}
        </div>
      )}
      {canUpload ? (
        <form className="stack" onSubmit={submit}>
          <div className="strong">{current ? '上傳新一代成品（會取代目前待審版本）' : '上傳成品影片'}</div>
          <p className="muted small">依腳本完成剪輯後上傳（MP4／MOV／MKV）。系統會以「不公開」上傳到 YouTube，審核通過後才會出現在學生短片牆。</p>
          <input key={fileKey} type="file" accept=".mp4,.mov,.mkv" onChange={(e) => setFile(e.target.files[0] || null)} />
          <Field label="YouTube 標題" hint={`${title.length}/100`} required><input className="input" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} required /></Field>
          <Field label="說明"><textarea className="input" rows={3} value={desc} maxLength={4000} onChange={(e) => setDesc(e.target.value)} /></Field>
          <label className="check"><input type="checkbox" checked={ai} onChange={(e) => setAi(e.target.checked)} /> 影片已加上全片常駐的「AI 生成內容」標示</label>
          <label className="check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> 若使用數位分身／聲音複製，已取得當事人書面同意</label>
          {error && <div className="alert alert-error" role="alert">{error}</div>}
          <div className="row end"><button className="btn btn-primary" disabled={busy || !file || !ai || !consent}>{busy ? '上傳中…' : '上傳並送審'}</button></div>
        </form>
      ) : (
        <div className="muted small">{script.status === 'evidence_ready' ? '請先生成腳本，再依腳本製作成品。' : script.status === 'approved' ? '成品已上架。' : script.status === 'dismissed' ? '此主題已放棄。' : ''}</div>
      )}
    </div>
  );
}

function ChangesModal({ open, onClose, script, onDone }) {
  const toast = useToast();
  const [type, setType] = useState('narrative');
  const [fb, setFb] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setType('narrative'); setFb(''); } }, [open]);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try { onDone(await post(`/short-scripts/${script._id}/request-changes`, { feedbackType: type, feedback: fb })); toast.success('已記錄修改意見，可按「依回饋重新生成」'); onClose(); } catch (err) { toast.error(err); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="要求修改腳本" size="sm">
      <form className="stack" onSubmit={submit}>
        <div className="radio-cards">
          <label className={`radio-card${type === 'narrative' ? ' active' : ''}`}><input type="radio" name="fbt" checked={type === 'narrative'} onChange={() => setType('narrative')} /><span className="strong">敘事調整</span><span className="small muted">內容正確，但說法、節奏、例子要改（沿用原證據）</span></label>
          <label className={`radio-card${type === 'retrieval' ? ' active' : ''}`}><input type="radio" name="fbt" checked={type === 'retrieval'} onChange={() => setType('retrieval')} /><span className="strong">內容／證據有誤</span><span className="small muted">找錯片段或內容不正確（依回饋重新檢索證據）</span></label>
        </div>
        <Field label="修改意見" required><textarea className="input" rows={4} value={fb} maxLength={1000} onChange={(e) => setFb(e.target.value)} required /></Field>
        <div className="row end"><button type="button" className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={busy || !fb.trim()}>送出</button></div>
      </form>
    </Modal>
  );
}

function DismissModal({ open, onClose, script, onDone }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  useEffect(() => { if (open) setReason(''); }, [open]);
  const submit = async (e) => {
    e.preventDefault();
    try { onDone(await post(`/short-scripts/${script._id}/dismiss`, { reason })); toast.success('已放棄此主題'); onClose(); } catch (err) { toast.error(err); }
  };
  return (
    <Modal open={open} onClose={onClose} title="放棄此主題" size="sm">
      <form className="stack" onSubmit={submit}>
        <p className="muted small">放棄後此主題不會再出現在候選清單，腳本保留供日後參考。</p>
        <Field label="放棄原因" required><textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required /></Field>
        <div className="row end"><button type="button" className="btn" onClick={onClose}>取消</button><button className="btn btn-danger" disabled={!reason.trim()}>放棄主題</button></div>
      </form>
    </Modal>
  );
}

function ScriptDetail({ scriptId, onListChanged }) {
  const toast = useToast();
  const d = useAsync(() => get(`/short-scripts/${scriptId}`), [scriptId]);
  const [tab, setTab] = useState('script');
  const [busy, setBusy] = useState('');
  const [modal, setModal] = useState(null);
  useEffect(() => { setTab('script'); }, [scriptId]);
  const update = (s) => { d.setData((cur) => ({ ...cur, ...s })); onListChanged(); };
  const run = async (kind, fn, msg) => {
    setBusy(kind);
    try { update(await fn()); if (msg) toast.success(msg); } catch (e) { toast.error(e); } finally { setBusy(''); }
  };
  if (d.loading) return <div className="card"><Loading /></div>;
  if (d.error) return <div className="card"><ErrorBox error={d.error} onRetry={d.reload} /></div>;
  const s = d.data;
  return (
    <div className="card stack">
      <div className="row between wrap">
        <div>
          <h2>{s.topic}</h2>
          <div className="muted small">建立者 {s.createdByName}・{fmtRelative(s.createdAt)}・提問 {s.selectionReason?.askCount} 次／{s.selectionReason?.uniqueAskerCount} 位學生</div>
        </div>
        <Badge tone={SCRIPT_STATUS[s.status]?.[0]}>{SCRIPT_STATUS[s.status]?.[1]}</Badge>
      </div>
      {s.sourceQuestions?.length > 0 && <div className="chips">{s.sourceQuestions.map((q) => <span key={q.question} className="chip static">「{q.question}」×{q.askCount}</span>)}</div>}
      <div className="row gap-sm wrap">
        {s.status === 'evidence_ready' && <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => run('gen', () => post(`/short-scripts/${s._id}/generate`), '腳本已生成')}>{busy === 'gen' ? '生成中…' : '✨ 生成腳本'}</button>}
        {['generated', 'approved'].includes(s.status) && <button type="button" className="btn btn-sm" onClick={() => setModal('changes')}>要求修改</button>}
        {s.status === 'changes_requested' && <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => run('regen', () => post(`/short-scripts/${s._id}/regenerate`), '已依回饋產生新版本')}>{busy === 'regen' ? '重新生成中…' : '🔁 依回饋重新生成'}</button>}
        {['evidence_ready', 'generated', 'changes_requested'].includes(s.status) && <button type="button" className="btn btn-sm btn-ghost-danger" onClick={() => setModal('dismiss')}>放棄主題</button>}
      </div>
      {s.status === 'dismissed' && <div className="note">放棄原因：{s.dismissReason}</div>}
      {s.status === 'changes_requested' && s.versions.at(-1)?.feedback && <div className="note">待處理回饋（{s.versions.at(-1).feedbackType === 'retrieval' ? '內容／證據' : '敘事'}）：{s.versions.at(-1).feedback}</div>}
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'script', label: '腳本' }, { value: 'evidence', label: '證據', count: s.evidence.length }, { value: 'asset', label: '成品' }]} />
      {tab === 'script' && (s.versions.length ? <ScriptView script={s} onChanged={update} /> : <div className="muted">尚未生成腳本。腳本只會引用已凍結的證據片段，確保內容來自課程影片。</div>)}
      {tab === 'evidence' && (
        <>
          <div className="muted small">證據於 {fmtDateTime(s.evidenceFrozenAt)} 凍結；腳本中每段的引用都必須對應這些片段。</div>
          <EvidenceList evidence={s.evidence} />
        </>
      )}
      {tab === 'asset' && <AssetPanel script={s} onChanged={() => d.reload({ silent: true })} />}
      <ChangesModal open={modal === 'changes'} script={s} onClose={() => setModal(null)} onDone={update} />
      <DismissModal open={modal === 'dismiss'} script={s} onClose={() => setModal(null)} onDone={update} />
    </div>
  );
}

export default function ShortScripts() {
  const { user } = useAuth();
  const toast = useToast();
  const courses = useAsync(() => get('/courses'), []);
  const [courseId, setCourseId] = useState('');
  const [selected, setSelected] = useState(null);
  const [creating, setCreating] = useState(null);
  useEffect(() => { if (!courseId && courses.data?.length) setCourseId(courses.data[0]._id); }, [courses.data, courseId]);
  const cands = useAsync(() => (courseId ? get(`/short-scripts/candidates${qs({ courseId })}`) : Promise.resolve([])), [courseId]);
  const scripts = useAsync(() => (courseId ? get(`/short-scripts${qs({ courseId })}`) : Promise.resolve([])), [courseId]);
  useEffect(() => { setSelected(null); }, [courseId]);

  const create = async (c) => {
    setCreating(c.topicKey);
    try {
      const s = await post('/short-scripts', { courseId, topicKey: c.topicKey });
      toast.success('已凍結證據，接著可以生成腳本');
      await Promise.all([cands.reload({ silent: true }), scripts.reload({ silent: true })]);
      setSelected(s._id);
    } catch (e) { toast.error(e); } finally { setCreating(null); }
  };
  const refreshLists = () => { scripts.reload({ silent: true }); cands.reload({ silent: true }); };

  return (
    <div className="page">
      <PageHeader title="短影音腳本" subtitle="把學生反覆詢問的主題，整理成有課程證據支持的一分鐘教學短片腳本"
        actions={<Link className="btn btn-sm" to={`/${user.role}/short-review`}>前往短片審核 →</Link>} />
      <ErrorBox error={courses.error} onRetry={courses.reload} />
      {courses.loading ? <Loading /> : !courses.data?.length ? <Empty icon="📚" title="還沒有課程" /> : (
        <>
          <div className="toolbar">
            <select className="input" value={courseId} onChange={(e) => setCourseId(e.target.value)} aria-label="選擇課程">
              {courses.data.map((c) => <option key={c._id} value={c._id}>{c.title}</option>)}
            </select>
          </div>
          <div className="grid-scripts">
            <div className="stack">
              <div className="card">
                <h2>① 候選主題</h2>
                <p className="muted small">依學生提問相似度聚類，依提問人數與次數排序；已處理過的主題不會重複出現。</p>
                {cands.loading ? <Loading /> : cands.error ? <ErrorBox error={cands.error} onRetry={cands.reload} /> : !cands.data?.length ? <div className="muted small">目前沒有新的候選主題（需要學生提問並得到課程內容回答）。</div> : (
                  <ul className="cand-list">
                    {cands.data.map((c) => (
                      <li key={c.topicKey}>
                        <div className="strong">#{c.rank} {c.topic}</div>
                        <div className="muted small">{c.uniqueAskerCount} 位學生・{c.askCount} 次提問・{fmtRelative(c.lastAskedAt)}</div>
                        {c.variants.length > 1 && <div className="small muted">相似問法：{c.variants.slice(1, 4).map((v) => `「${v.question}」`).join('、')}</div>}
                        <button type="button" className="btn btn-xs btn-primary" disabled={!!creating} onClick={() => create(c)}>{creating === c.topicKey ? '凍結證據中…' : '建立腳本'}</button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="card">
                <h2>腳本清單</h2>
                {scripts.loading ? <Loading /> : !scripts.data?.length ? <div className="muted small">尚未建立腳本</div> : (
                  <ul className="script-list">
                    {scripts.data.map((s) => (
                      <li key={s._id}>
                        <button type="button" className={`script-item${selected === s._id ? ' active' : ''}`} onClick={() => setSelected(s._id)}>
                          <span className="strong">{s.topic}</span>
                          <span className="row gap-xs wrap"><Badge tone={SCRIPT_STATUS[s.status]?.[0]}>{SCRIPT_STATUS[s.status]?.[1]}</Badge><span className="muted small">v{s.versionCount}・證據 {s.evidenceCount}・成品 {s.assetCount}</span></span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
            <div>
              {selected ? <ScriptDetail scriptId={selected} onListChanged={refreshLists} /> : (
                <div className="card"><Empty icon="📝" title="選擇或建立一個腳本">從左側候選主題建立腳本，或點選既有腳本查看內容。</Empty></div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
