/** LINE 綁定／詢問助教 QR：掃描後開啟 LINE 並帶入「綁定 XXXXXX」訊息（帶課程時同時切換到該課程） */
import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { post } from '../api';
import { useAuth } from '../auth';
import { Modal, Loading, ErrorBox, copyText, useToast } from '../ui';

export function useCountdown(expiresAt) {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!expiresAt) return undefined;
    const tick = () => setLeft(Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAt]);
  return left;
}

export function BindCodeView({ data, onRenew }) {
  const { meta } = useAuth();
  const toast = useToast();
  const left = useCountdown(data?.expiresAt);
  if (!data) return null;
  const expired = left <= 0;
  const mm = String(Math.floor(left / 60)).padStart(2, '0');
  const ss = String(left % 60).padStart(2, '0');
  return (
    <div className="bind-view">
      <div className={`qr-box${expired ? ' expired' : ''}`}>
        <QRCodeSVG value={data.deepLink} size={188} marginSize={2} />
        {expired && <div className="qr-expired">已過期</div>}
      </div>
      <div className="bind-info">
        <div className="muted small">用手機掃描 QR，LINE 會自動帶入以下訊息，按送出即可：</div>
        <div className="bind-code">{data.messageText}</div>
        <div className={`small ${left < 60 ? 'text-danger' : 'muted'}`}>{expired ? '綁定碼已過期，請重新產生' : `有效時間剩 ${mm}:${ss}（一次性，10 分鐘內有效）`}</div>
        <div className="row gap-sm wrap">
          <button type="button" className="btn btn-sm" onClick={async () => { if (await copyText(data.messageText)) toast.success('已複製綁定訊息'); }}>複製訊息</button>
          <a className="btn btn-sm" href={data.addFriendUrl} target="_blank" rel="noreferrer">加入官方帳號 {data.basicId}</a>
          {onRenew && <button type="button" className="btn btn-sm" onClick={onRenew}>重新產生</button>}
        </div>
        {meta?.line?.mode === 'simulator' && meta?.features?.devTools && (
          <div className="alert alert-info compact">
            本機未設定 LINE Channel，可改用 <a href={`/dev/line?text=${encodeURIComponent(data.messageText)}`} target="_blank" rel="noreferrer">LINE 模擬器</a> 測試（會自動帶入綁定訊息）。
          </div>
        )}
      </div>
    </div>
  );
}

export default function LineQrModal({ open, onClose, course }) {
  const { meta } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const load = async () => {
    setError(null);
    setData(null);
    try { setData(await post('/line/bind-token', { courseId: course._id })); } catch (e) { setError(e); }
  };
  useEffect(() => { if (open && course) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open, course?._id]);
  return (
    <Modal open={open} onClose={onClose} title={`在 LINE 詢問助教：${course?.title || ''}`} size="md">
      <p className="muted">掃描後傳送訊息即可完成帳號綁定，並把 LINE 助教切換到這門課。已綁定的同學也可以用這個 QR 快速切換課程。</p>
      {meta?.line?.mode === 'simulator' && !meta.features?.devTools && (
        <div className="alert alert-info compact">這個展示版沒有連接真的 LINE 官方帳號，掃 QR 不會有回應。請直接在課程頁向 AI 助教提問。</div>
      )}
      <ErrorBox error={error} onRetry={load} />
      {!data && !error ? <Loading /> : <BindCodeView data={data} onRenew={load} />}
    </Modal>
  );
}
