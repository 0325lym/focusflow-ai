import { Link } from 'react-router-dom';
import { useAuth } from '../../auth';
import { useDocumentTitle } from '../../ui';
import GuestButton from '../../components/GuestButton';

const FEATURES = [
  { icon: '🎯', title: '問題直接對到影片時間點', text: '看不懂就問，AI 助教只根據課程影片內容回答，並附上可點擊的參考片段，一鍵跳回老師講解的那一秒。' },
  { icon: '💬', title: 'LINE 也能問', text: '綁定 LINE 之後，通勤、睡前想到問題直接傳訊息，回答一樣附上影片連結，提問次數與網頁合併計算。' },
  { icon: '⚡', title: '常見問題秒回', text: '同學問過的相似問題會由 FAQ 快取直接回覆；老師更新影片後自動失效，答案永遠跟著最新內容。' },
  { icon: '🎬', title: '從提問長出教學短片', text: '系統把同學反覆詢問的主題整理成有證據的短片腳本，老師審核後上架到學生的短片牆。' },
  { icon: '📤', title: '老師上傳就好', text: '一次上傳多支影片，自動語音轉文字、切段、建立向量索引，處理進度與失敗原因清楚可見。' },
  { icon: '📊', title: '看得見的學習狀況', text: '學生看到自己的學習進度與提問紀錄；老師看到哪些影片最常被引用、哪些問題課程沒講到。' },
];

export default function Landing() {
  useDocumentTitle('');
  const { meta } = useAuth();
  const guest = meta?.features?.guestLogin;
  return (
    <div className="landing">
      <header className="landing-nav">
        <div className="brand"><span className="brand-mark" aria-hidden="true">F</span><span className="brand-text">FocusFlow <b>AI</b></span></div>
        <nav className="row gap-sm">
          <Link to="/login" className="btn btn-ghost">登入</Link>
          <Link to="/register" className="btn btn-primary">學生註冊</Link>
        </nav>
      </header>
      <section className="hero">
        <div className="hero-text">
          <span className="pill">課程影片 × AI 助教</span>
          <h1>看課卡住了？<br /><span className="grad">問一句，就回到老師講的那一秒。</span></h1>
          <p className="lead">FocusFlow 把老師的課程影片變成可以提問的知識庫。回答只根據課程內容，附上影片時間點，讓你不用再拖著進度條找答案。</p>
          <div className="row gap-sm wrap">
            {guest && <GuestButton />}
            <Link to="/login" className={`btn btn-lg${guest ? '' : ' btn-primary'}`}>{guest ? '登入' : '開始學習'}</Link>
            <Link to="/login?role=teacher" className="btn btn-lg">我是老師</Link>
          </div>
        </div>
        <div className="hero-demo" aria-hidden="true">
          <div className="demo-chat">
            <div className="bubble user">什麼是過度擬合？</div>
            <div className="bubble bot">
              過度擬合是模型把訓練資料「背起來」，遇到新資料就表現很差。避免方法包括增加資料量、使用驗證集與正規化。[1]
              <div className="demo-src">▶ 第二講：機器學習的三種類型　00:42–01:24</div>
            </div>
          </div>
        </div>
      </section>
      <section className="features">
        {FEATURES.map((f) => (
          <div key={f.title} className="feature">
            <div className="feature-icon" aria-hidden="true">{f.icon}</div>
            <h3>{f.title}</h3>
            <p>{f.text}</p>
          </div>
        ))}
      </section>
      <footer className="landing-foot">
        <span>© FocusFlow AI</span>
        <Link to="/admin" className="muted">管理員入口</Link>
      </footer>
    </div>
  );
}
