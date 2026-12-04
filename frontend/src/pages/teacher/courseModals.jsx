/** 課程管理用的對話框：課程表單、學生名單（指派／CSV 匯入／撤銷）、FAQ 快取、學生提問、掛載影片、補上傳逐字稿 */
import { useEffect, useState } from 'react';
import { get, post, patch, del, postForm, qs } from '../../api';
import { useAuth } from '../../auth';
import {
  Modal, Field, Loading, ErrorBox, Badge, ProgressBar, fmtDateTime, fmtRelative, fmtSec, useAsync, useToast, useConfirm, Tabs, Empty, charLen,
} from '../../ui';

export const COURSE_STATUS = { draft: ['gray', '草稿'], published: ['green', '已發布'], archived: ['amber', '已封存'] };

export function CourseFormModal({ open, onClose, course, admin, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState({ title: '', description: '', status: 'draft', teacherId: '' });
  const [teachers, setTeachers] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setError('');
    setForm(course ? { title: course.title, description: course.description || '', status: course.status, teacherId: course.teacherId } : { title: '', description: '', status: 'draft', teacherId: '' });
    if (admin) get(`/admin/users${qs({ role: 'teacher' })}`).then((list) => setTeachers(list.filter((t) => t.isActive))).catch((e) => setError(e.message));
  }, [open, course, admin]);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const body = { title: form.title, description: form.description, status: form.status };
      if (admin) body.teacherId = form.teacherId;
      const saved = course ? await patch(`/courses/${course._id}`, body) : await post('/courses', body);
      toast.success(course ? '課程已更新' : '課程已建立');
      onSaved?.(saved);
      onClose();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const unpublishing = course && course.status === 'published' && form.status !== 'published';
  return (
    <Modal open={open} onClose={onClose} title={course ? '編輯課程' : '新增課程'}>
      <form className="stack" onSubmit={submit}>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <Field label="課程名稱" hint={`${charLen(form.title)}/80`} required>
          <input className="input" value={form.title} maxLength={80} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
        </Field>
        <Field label="課程說明" hint={`${charLen(form.description)}/1000`}>
          <textarea className="input" rows={4} maxLength={1000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </Field>
        <div className="grid-2">
          <Field label="狀態" hint="只有「已發布」的課程學生看得到">
            <select className="input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              <option value="draft">草稿</option>
              <option value="published">已發布</option>
              <option value="archived">已封存</option>
            </select>
          </Field>
          {admin && (
            <Field label="授課教師" required>
              <select className="input" value={form.teacherId} onChange={(e) => setForm({ ...form, teacherId: e.target.value })} required>
                <option value="">請選擇…</option>
                {teachers.map((t) => <option key={t._id} value={t._id}>{t.name}（{t.email}）</option>)}
              </select>
            </Field>
          )}
        </div>
        {unpublishing && <div className="alert alert-warn compact">取消發布後，學生將看不到此課程，LINE 上選擇此課程的學生也會被清除課程選擇。</div>}
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? '儲存中…' : '儲存'}</button>
        </div>
      </form>
    </Modal>
  );
}

const SAMPLE_CSV = 'studentId,name,email\nS11200001,王小明,s11200001@example.edu.tw\nS11200002,李小華,s11200002@example.edu.tw\n';

export function StudentsModal({ open, onClose, course, onChanged }) {
  const { meta } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const [tab, setTab] = useState('list');
  const roster = useAsync(() => (open && course ? get(`/courses/${course._id}/enrollments`) : Promise.resolve(null)), [open, course?._id]);
  const [email, setEmail] = useState('');
  const [csvText, setCsvText] = useState('');
  const [file, setFile] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('active');
  useEffect(() => { if (open) { setTab('list'); setResult(null); setEmail(''); setCsvText(''); setFile(null); } }, [open]);

  const assign = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await post(`/courses/${course._id}/enrollments`, { email });
      toast.success(r.created ? `已加入 ${r.student.name}` : r.reactivated ? `已恢復 ${r.student.name} 的修課資格` : `${r.student.name} 已在名單中`);
      setEmail('');
      roster.reload({ silent: true });
      onChanged?.();
    } catch (err) { toast.error(err); } finally { setBusy(false); }
  };

  const revoke = async (en) => {
    const ok = await confirm({ title: '撤銷修課資格', message: `確定要撤銷「${en.name}」的修課資格嗎？撤銷後學生看不到此課程，LINE 若選擇此課程也會被清除。之後可以再加回來。`, confirmText: '撤銷', danger: true });
    if (!ok) return;
    try {
      await del(`/courses/${course._id}/enrollments/${en._id}`);
      toast.success('已撤銷修課資格');
      roster.reload({ silent: true });
      onChanged?.();
    } catch (err) { toast.error(err); }
  };

  const doImport = async (e) => {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      let r;
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        r = await postForm(`/courses/${course._id}/enrollments/import`, fd);
      } else {
        r = await post(`/courses/${course._id}/enrollments/import`, { csvText });
      }
      setResult(r);
      roster.reload({ silent: true });
      onChanged?.();
    } catch (err) { toast.error(err); } finally { setBusy(false); }
  };

  const items = (roster.data?.items || []).filter((x) => filter === 'all' || x.status === filter);
  const activeCount = (roster.data?.items || []).filter((x) => x.status === 'active').length;

  return (
    <Modal open={open} onClose={onClose} title={`學生名單：${course?.title || ''}`} size="lg">
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'list', label: '修課名單', count: activeCount }, { value: 'add', label: '加入學生' }, { value: 'import', label: 'CSV 匯入' }]} />
      {tab === 'list' && (
        <>
          <ErrorBox error={roster.error} onRetry={roster.reload} />
          <div className="row between">
            <select className="input input-sm" style={{ width: 160 }} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="篩選">
              <option value="active">有效修課</option>
              <option value="revoked">已撤銷</option>
              <option value="all">全部</option>
            </select>
            <span className="muted small">共 {items.length} 位</span>
          </div>
          {roster.loading ? <Loading /> : !items.length ? <div className="muted pad center">名單中沒有學生</div> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>姓名</th><th>學號</th><th>Email</th><th>學習進度</th><th>提問</th><th>狀態</th><th /></tr></thead>
                <tbody>
                  {items.map((en) => (
                    <tr key={en._id}>
                      <td className="strong">{en.name}</td>
                      <td>{en.studentNo || '—'}</td>
                      <td className="small">{en.email}</td>
                      <td style={{ minWidth: 120 }}><div className="row gap-sm"><ProgressBar value={en.progress} /><span className="small">{en.progress}%</span></div></td>
                      <td>{en.questionCount}</td>
                      <td>{en.status === 'active' ? <Badge tone="green">有效</Badge> : <Badge tone="gray" title={fmtDateTime(en.revokedAt)}>已撤銷</Badge>}</td>
                      <td className="right">{en.status === 'active' && <button type="button" className="btn btn-sm btn-ghost-danger" onClick={() => revoke(en)}>撤銷</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {tab === 'add' && (
        <form className="stack" onSubmit={assign}>
          <p className="muted">輸入學生註冊時使用的完整 Email。學生必須已註冊且帳號為啟用狀態；撤銷過的學生會恢復修課資格。</p>
          <Field label="學生 Email" required>
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
          <div className="row end"><button className="btn btn-primary" disabled={busy}>{busy ? '加入中…' : '加入課程'}</button></div>
        </form>
      )}
      {tab === 'import' && (
        <form className="stack" onSubmit={doImport}>
          <p className="muted">CSV 欄位：<code>studentId,name,email</code>（第一列為標題），一次最多 {meta?.limits?.rosterMax || 200} 位。尚未註冊的學生會自動建立帳號，<b>初始密碼為學號</b>（至少 8 碼），首次登入會提醒變更密碼。</p>
          <Field label="選擇 CSV 檔">
            <input type="file" accept=".csv,text/csv" onChange={(e) => { setFile(e.target.files[0] || null); setResult(null); }} />
          </Field>
          {!file && (
            <Field label="或直接貼上 CSV 內容">
              <textarea className="input mono" rows={6} value={csvText} placeholder={SAMPLE_CSV} onChange={(e) => setCsvText(e.target.value)} />
            </Field>
          )}
          <div className="row between">
            <button type="button" className="link-btn" onClick={() => { setFile(null); setCsvText(SAMPLE_CSV); }}>帶入範例</button>
            <button className="btn btn-primary" disabled={busy || (!file && !csvText.trim())}>{busy ? '匯入中…' : '開始匯入'}</button>
          </div>
          {result && (
            <div className="card card-flat">
              <div className="strong">匯入結果（共 {result.total} 列）</div>
              <div className="row gap-md wrap small">
                <span>新建帳號 <b>{result.created}</b></span>
                <span>新加入課程 <b>{result.enrolled}</b></span>
                <span>恢復資格 <b>{result.reactivated}</b></span>
                <span>原本已在名單 <b>{result.alreadyEnrolled}</b></span>
                <span className={result.skipped.length ? 'text-danger' : ''}>略過 <b>{result.skipped.length}</b></span>
              </div>
              {result.skipped.length > 0 && (
                <table className="table compact">
                  <thead><tr><th>列</th><th>姓名</th><th>Email</th><th>原因</th></tr></thead>
                  <tbody>{result.skipped.map((s, i) => <tr key={i}><td>{s.line}</td><td>{s.name || '—'}</td><td>{s.email || '—'}</td><td className="text-danger">{s.reason}</td></tr>)}</tbody>
                </table>
              )}
            </div>
          )}
        </form>
      )}
    </Modal>
  );
}

export function FaqModal({ open, onClose, course }) {
  const toast = useToast();
  const confirm = useConfirm();
  const faqs = useAsync(() => (open && course ? get(`/courses/${course._id}/faqs`) : Promise.resolve(null)), [open, course?._id]);
  const clear = async () => {
    const ok = await confirm({ title: '清除 FAQ 快取', message: '清除後，下一次相同的問題會重新檢索並產生回答。影片更新時系統也會自動清除。確定要清除嗎？', confirmText: '清除', danger: true });
    if (!ok) return;
    try { const r = await del(`/courses/${course._id}/faqs`); toast.success(`已清除 ${r.cleared ?? 0} 筆快取`); faqs.reload(); } catch (e) { toast.error(e); }
  };
  return (
    <Modal open={open} onClose={onClose} title={`FAQ 快取：${course?.title || ''}`} size="lg"
      footer={<button type="button" className="btn btn-danger btn-sm" onClick={clear} disabled={!faqs.data?.length}>清除全部快取</button>}>
      <p className="muted small">相同或高度相似（相似度 ≥ 0.95）的問題會直接使用快取回答；找不到內容的回答不會進入快取。</p>
      <ErrorBox error={faqs.error} onRetry={faqs.reload} />
      {faqs.loading ? <Loading /> : !faqs.data?.length ? <Empty icon="⚡" title="目前沒有快取">學生提問並得到回答後會自動建立。</Empty> : (
        <div className="stack">
          {faqs.data.map((f) => (
            <details key={f._id} className="faq-item">
              <summary><span className="strong">{f.question}</span><span className="muted small">命中 {f.hitCount} 次・{fmtRelative(f.lastHitAt || f.createdAt)}</span></summary>
              <div className="pre-wrap small">{f.answer}</div>
              <div className="muted small">引用：{(f.sources || []).map((s) => `${s.videoTitle} ${fmtSec(s.startSec)}`).join('、') || '—'}</div>
            </details>
          ))}
        </div>
      )}
    </Modal>
  );
}

const Q_STATUS = { answered: ['blue', '已回答'], no_match: ['amber', '課程未涵蓋'], failed: ['red', '失敗'] };
export function QuestionsModal({ open, onClose, course }) {
  const qsData = useAsync(() => (open && course ? get(`/courses/${course._id}/questions`) : Promise.resolve(null)), [open, course?._id]);
  const [filter, setFilter] = useState('');
  const items = (qsData.data || []).filter((q) => !filter || q.status === filter);
  return (
    <Modal open={open} onClose={onClose} title={`學生提問：${course?.title || ''}`} size="lg">
      <div className="row between">
        <select className="input input-sm" style={{ width: 180 }} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="篩選狀態">
          <option value="">全部狀態</option>
          <option value="answered">已回答</option>
          <option value="no_match">課程未涵蓋</option>
          <option value="failed">失敗</option>
        </select>
        <span className="muted small">共 {items.length} 筆</span>
      </div>
      <ErrorBox error={qsData.error} onRetry={qsData.reload} />
      {qsData.loading ? <Loading /> : !items.length ? <div className="muted pad center">沒有提問紀錄</div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>問題</th><th>學生</th><th>管道</th><th>狀態</th><th>引用片段</th><th>時間</th></tr></thead>
            <tbody>
              {items.map((q) => (
                <tr key={q._id}>
                  <td>{q.question}{q.faqHit && <> <Badge tone="blue">FAQ</Badge></>}</td>
                  <td className="nowrap">{q.studentName}</td>
                  <td><Badge tone={q.channel === 'line' ? 'green' : 'gray'}>{q.channel === 'line' ? 'LINE' : '網頁'}</Badge></td>
                  <td><Badge tone={Q_STATUS[q.status]?.[0]}>{Q_STATUS[q.status]?.[1] || q.status}</Badge></td>
                  <td className="small">{(q.sources || []).slice(0, 2).map((s, i) => <div key={i}>{s.videoTitle} {fmtSec(s.startSec)}</div>)}</td>
                  <td className="muted small nowrap">{fmtDateTime(q.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

export function MountModal({ open, onClose, course, onMounted }) {
  const toast = useToast();
  const list = useAsync(() => (open && course ? get(`/courses/${course._id}/mountable-videos`) : Promise.resolve(null)), [open, course?._id]);
  const [busyId, setBusyId] = useState(null);
  const [kw, setKw] = useState('');
  const mount = async (v) => {
    setBusyId(v._id);
    try {
      await post(`/videos/${v._id}/mount`, { courseId: course._id });
      toast.success(`已將「${v.title}」掛載到本課程`);
      list.setData((xs) => xs.filter((x) => x._id !== v._id));
      onMounted?.();
    } catch (e) { toast.error(e); } finally { setBusyId(null); }
  };
  const items = (list.data || []).filter((v) => !kw || v.title.includes(kw) || (v.courseTitle || '').includes(kw));
  return (
    <Modal open={open} onClose={onClose} title={`掛載既有影片到：${course?.title || ''}`} size="lg">
      <p className="muted small">掛載不會複製影片，同一支影片可同時出現在多門課程；影片更新或刪除時所有課程同步。只有「處理完成」的影片可掛載。</p>
      <input className="input" placeholder="搜尋影片或課程名稱" value={kw} onChange={(e) => setKw(e.target.value)} />
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading ? <Loading /> : !items.length ? <div className="muted pad center">沒有可掛載的影片</div> : (
        <ul className="simple-list">
          {items.map((v) => (
            <li key={v._id} className="row between">
              <span><span className="strong">{v.title}</span><br /><span className="muted small">來源課程：{v.courseTitle}・{v.segmentCount} 段</span></span>
              <button type="button" className="btn btn-sm btn-primary" disabled={busyId === v._id || v.status !== 'completed'} onClick={() => mount(v)}>{busyId === v._id ? '掛載中…' : '掛載'}</button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export function TranscriptModal({ open, onClose, video, onDone }) {
  const toast = useToast();
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setFile(null); }, [open]);
  const submit = async (e) => {
    e.preventDefault();
    if (!file) return;
    const fd = new FormData();
    fd.append('transcript', file);
    setBusy(true);
    try {
      await postForm(`/videos/${video._id}/transcript`, fd);
      toast.success('逐字稿已上傳，影片會自動重新處理');
      onDone?.();
      onClose();
    } catch (err) { toast.error(err); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={`上傳逐字稿：${video?.title || ''}`} size="sm">
      <form className="stack" onSubmit={submit}>
        <p className="muted small">未設定語音轉文字服務時，可上傳字幕檔（.srt、.vtt 或含時間標記的 .txt，例如 <code>[01:23] 內容</code>）。上傳後失敗的影片會自動重新排入處理。</p>
        <input type="file" accept=".srt,.vtt,.txt" onChange={(e) => setFile(e.target.files[0] || null)} />
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" disabled={!file || busy}>{busy ? '上傳中…' : '上傳'}</button>
        </div>
      </form>
    </Modal>
  );
}
