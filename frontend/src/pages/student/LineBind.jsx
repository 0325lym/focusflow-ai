import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { get, post, del } from '../../api';
import { useAuth } from '../../auth';
import { PageHeader, useAsync, Loading, ErrorBox, Badge, fmtDateTime, useToast, useConfirm, useInterval } from '../../ui';
import { BindCodeView } from '../../components/LineQrModal';

export default function LineBind() {
  const { refreshUser, meta } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const st = useAsync(() => get('/line/status'), []);
  const [code, setCode] = useState(null);
  const [busy, setBusy] = useState(false);

  // 顯示綁定碼期間定期確認是否已完成綁定
  useInterval(async () => {
    const s = await get('/line/status').catch(() => null);
    if (s?.bound && !st.data?.bound) {
      st.setData(s);
      setCode(null);
      toast.success('LINE 綁定成功！');
      refreshUser().catch(() => {});
    }
  }, 4000, !!code && !st.data?.bound);

  const issue = async () => {
    setBusy(true);
    try { setCode(await post('/line/bind-token', {})); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };

  const unbind = async () => {
    const ok = await confirm({ title: '解除 LINE 綁定', message: '解除後 LINE 助教將無法回答你的問題，之後可以隨時重新綁定。確定要解除嗎？', confirmText: '解除綁定', danger: true });
    if (!ok) return;
    try {
      await del('/line/bind');
      toast.success('已解除 LINE 綁定');
      st.reload();
      refreshUser().catch(() => {});
    } catch (e) { toast.error(e); }
  };

  const s = st.data;
  return (
    <div className="page">
      <PageHeader title="LINE 提問" subtitle="綁定 LINE 官方帳號，在手機上直接問課程助教" />
      <ErrorBox error={st.error} onRetry={st.reload} />
      {s?.mode === 'simulator' && meta && !meta.features?.devTools && (
        <div className="alert alert-info">這個展示版沒有連接真的 LINE 官方帳號，掃 QR 不會有回應。請到「我的課程」的課程頁直接向 AI 助教提問，回答方式相同。</div>
      )}
      {st.loading ? <Loading /> : s && (
        <div className="grid-2">
          <div className="card stack">
            <h2>綁定狀態</h2>
            {s.bound ? (
              <>
                <p><Badge tone="green">✓ 已綁定</Badge>　綁定時間：{fmtDateTime(s.boundAt)}</p>
                <p>目前 LINE 提問的課程：<b>{s.activeCourse?.title || '尚未選擇'}</b></p>
                <p className="muted small">在 LINE 輸入「切換課程」可以更換課程；也可以在課程頁按「LINE 詢問助教」掃 QR 直接切換。</p>
                <div><button type="button" className="btn btn-danger btn-sm" onClick={unbind}>解除綁定</button></div>
              </>
            ) : code ? (
              <BindCodeView data={code} onRenew={issue} />
            ) : (
              <>
                <p className="muted">還沒有綁定。按下按鈕取得一次性綁定碼（10 分鐘有效），再用 LINE 傳給官方帳號即可。</p>
                <div><button type="button" className="btn btn-primary" onClick={issue} disabled={busy}>{busy ? '產生中…' : '取得綁定碼'}</button></div>
              </>
            )}
          </div>
          <div className="card stack">
            <h2>使用步驟</h2>
            <ol className="steps">
              <li>用 LINE 加入官方帳號 <b>{s.basicId}</b>（掃描下方 QR）</li>
              <li>取得綁定碼，傳送「綁定 綁定碼」給官方帳號</li>
              <li>輸入「切換課程」選擇要問的課程（最多列出 4 門）</li>
              <li>直接輸入問題，每題最多 {meta?.limits?.maxQuestionLength || 50} 字，額度與網頁合併計算</li>
            </ol>
            <div className="row gap-md wrap">
              <div className="qr-box small-qr"><QRCodeSVG value={s.addFriendUrl} size={120} marginSize={2} /></div>
              <div className="muted small">加好友 QR<br /><a href={s.addFriendUrl} target="_blank" rel="noreferrer">{s.addFriendUrl}</a></div>
            </div>
            {s.mode === 'simulator' && meta?.features?.devTools && (
              <div className="alert alert-info compact">目前為本機模擬模式（未設定 LINE Channel Access Token），可以用 <a href={`${import.meta.env.BASE_URL}dev/line`} target="_blank" rel="noreferrer">LINE 模擬器</a> 完整測試綁定與提問流程。</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
