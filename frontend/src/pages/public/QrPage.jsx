/**
 * 投影用的 QR code（/qr）：現場觀眾掃描後進入首頁，按「免註冊，直接體驗」。
 * 已經有公開網址時，QR code 就是這個網站自己的網址。
 * 在展示電腦上（localhost）手機連不到，要用 npm run share 印出來的連結開啟，公開網址放在 # 後面（不會送到伺服器）。
 */
import { useRef } from 'react';
import { useLocation, Link } from 'react-router-dom';
import { QRCodeCanvas, QRCodeSVG } from 'qrcode.react';
import { useDocumentTitle } from '../../ui';

const { hostname, origin } = window.location;
const ON_PRESENTER_PC = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
// 通道網址要帶存取碼才進得去，而這裡拿不到存取碼
const NEEDS_LINK = ON_PRESENTER_PC || hostname.endsWith('.trycloudflare.com');

function targetUrl(hash) {
  if (!NEEDS_LINK) return origin + import.meta.env.BASE_URL;
  if (!ON_PRESENTER_PC) return null; // 只有展示電腦自己的頁面才接受指定的網址
  try {
    const u = new URL(decodeURIComponent(hash.slice(1)));
    return u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
}

export default function QrPage() {
  useDocumentTitle('掃描體驗');
  const { hash } = useLocation();
  const canvas = useRef(null);
  const url = targetUrl(hash);

  if (!url) {
    return (
      <div className="center-page">
        <div className="card narrow">
          <h1>還沒有可以掃描的網址</h1>
          <p className="muted">手機連不到展示電腦的 localhost。請在 backend 資料夾執行 <code>npm run share</code>，再用畫面上印出的「投影用 QR code」連結開啟這一頁。</p>
          <Link className="btn btn-primary" to="/">回到首頁</Link>
        </div>
      </div>
    );
  }

  const download = () => {
    const a = document.createElement('a');
    a.href = canvas.current.toDataURL('image/png');
    a.download = 'focusflow-qr.png';
    a.click();
  };

  return (
    <main className="qr-page">
      <div className="qr-page-text">
        <div className="brand"><span className="brand-mark" aria-hidden="true">F</span><span className="brand-text">FocusFlow <b>AI</b></span></div>
        <h1>掃描 QR code，<br /><span className="grad">現在就問 AI 助教</span></h1>
        <ol>
          <li>用手機的<b>相機</b>掃描，在瀏覽器開啟</li>
          <li>按「<b>免註冊，直接體驗</b>」</li>
          <li>問一題試試：<b>什麼是過度擬合？</b></li>
        </ol>
        <div className="qr-page-foot">
          <span className="muted">{new URL(url).host}{new URL(url).pathname.replace(/\/$/, '')}</span>
          <button type="button" className="btn btn-sm" onClick={download}>下載 QR code 圖片</button>
        </div>
      </div>
      <div className="qr-page-code">
        <QRCodeSVG value={url} level="M" marginSize={4} title="FocusFlow AI 的 QR code" data-url={url} />
        <QRCodeCanvas ref={canvas} value={url} level="M" marginSize={4} size={1200} style={{ display: 'none' }} />
      </div>
    </main>
  );
}
