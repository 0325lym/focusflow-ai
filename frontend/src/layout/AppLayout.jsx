import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate, Link } from 'react-router-dom';
import { useAuth, ROLE_LABEL } from '../auth';
import { Avatar } from '../ui';
import NotificationBell from './NotificationBell';
import FeedbackModal from './FeedbackModal';

function navFor(role, features) {
  const shorts = features?.shortScripts;
  if (role === 'student') {
    return [
      { to: '/student/dashboard', icon: '📊', label: '學習儀表板' },
      { to: '/student/courses', icon: '📚', label: '我的課程' },
      { to: '/student/line', icon: '💬', label: 'LINE 提問' },
      { to: '/student/shorts', icon: '🎬', label: '教學短片' },
    ];
  }
  if (role === 'teacher') {
    return [
      { to: '/teacher/dashboard', icon: '📊', label: '教學儀表板' },
      { to: '/teacher/courses', icon: '📚', label: '課程管理' },
      { to: '/teacher/upload', icon: '⬆️', label: '上傳影片' },
      ...(shorts ? [
        { to: '/teacher/short-scripts', icon: '📝', label: '短影音腳本' },
        { to: '/teacher/short-review', icon: '✅', label: '短片審核' },
      ] : []),
    ];
  }
  return [
    { to: '/admin/overview', icon: '🏠', label: '系統總覽' },
    { to: '/admin/users', icon: '👥', label: '使用者管理' },
    { to: '/admin/courses', icon: '📚', label: '課程管理' },
    { to: '/admin/videos', icon: '🎞️', label: '影片管理' },
    { to: '/admin/upload', icon: '⬆️', label: '上傳影片' },
    ...(shorts ? [
      { to: '/admin/short-scripts', icon: '📝', label: '短影音腳本' },
      { to: '/admin/short-review', icon: '✅', label: '短片審核' },
    ] : []),
    { to: '/admin/feedback', icon: '🛠️', label: '問題回報' },
    { to: '/admin/stats', icon: '📈', label: '使用統計' },
    { to: '/admin/eval', icon: '🧪', label: 'AI 回答評測' },
  ];
}

function UserMenu() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const navigate = useNavigate();
  useEffect(() => {
    const onDoc = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  const base = `/${user.role}`;
  return (
    <div className="user-menu" ref={ref}>
      <button type="button" className="user-btn" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu">
        <Avatar user={user} self size={32} />
        <span className="user-btn-text">
          <span className="user-name">{user.name}</span>
          <span className="user-role">{ROLE_LABEL[user.role]}</span>
        </span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="dropdown" role="menu">
          <div className="dropdown-head">
            <div className="strong">{user.name}</div>
            <div className="muted small">{user.isGuest ? '免註冊體驗中' : user.email}</div>
          </div>
          <button type="button" role="menuitem" className="dropdown-item" onClick={() => { setOpen(false); navigate(`${base}/profile`); }}>👤 個人資料</button>
          <button type="button" role="menuitem" className="dropdown-item" onClick={() => { setOpen(false); logout(); navigate(user.role === 'admin' ? '/admin' : '/login'); }}>🚪 登出</button>
        </div>
      )}
    </div>
  );
}

export default function AppLayout() {
  const { user, meta } = useAuth();
  const [navOpen, setNavOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => { setNavOpen(false); }, [loc.pathname]);
  const items = navFor(user.role, meta?.features);
  const canReport = user.role === 'student' || user.role === 'teacher';

  return (
    <div className={`shell${navOpen ? ' nav-open' : ''}`}>
      <aside className="sidebar" aria-label="主選單">
        <Link to={`/${user.role === 'admin' ? 'admin/overview' : `${user.role}/dashboard`}`} className="brand">
          <span className="brand-mark" aria-hidden="true">F</span>
          <span className="brand-text">FocusFlow <b>AI</b></span>
        </Link>
        <div className="sidebar-role">{ROLE_LABEL[user.role]}專區</div>
        <nav className="nav">
          {items.map((it) => (
            <NavLink key={it.to} to={it.to} className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
              <span className="nav-icon" aria-hidden="true">{it.icon}</span>
              <span>{it.label}</span>
            </NavLink>
          ))}
        </nav>
        {meta?.features?.devTools && (
          <div className="nav-dev">
            <div className="nav-dev-title">開發工具（本機）</div>
            <a className="nav-item small" href={`${import.meta.env.BASE_URL}dev/line`} target="_blank" rel="noreferrer"><span className="nav-icon" aria-hidden="true">📱</span>LINE 模擬器</a>
            <a className="nav-item small" href={`${import.meta.env.BASE_URL}dev/mail`} target="_blank" rel="noreferrer"><span className="nav-icon" aria-hidden="true">✉️</span>開發信箱</a>
          </div>
        )}
      </aside>
      {navOpen && <div className="nav-scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />}
      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-btn hamburger" onClick={() => setNavOpen((v) => !v)} aria-label="開啟選單">☰</button>
          <div className="topbar-spacer" />
          {meta?.surveyUrl && (
            <a className="btn btn-ghost btn-sm" href={meta.surveyUrl} target="_blank" rel="noreferrer" title="使用回饋問卷" aria-label="使用回饋問卷">📋<span className="hide-sm"> 使用回饋問卷</span></a>
          )}
          {canReport && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFeedbackOpen(true)} title="回報問題" aria-label="回報問題">🐞<span className="hide-sm"> 回報問題</span></button>
          )}
          <NotificationBell />
          <UserMenu />
        </header>
        {user.mustChangePassword && (
          <div className="banner banner-warn" role="alert">
            你的帳號使用的是初始密碼，為了安全請盡快 <Link to={`/${user.role}/profile`}>變更密碼</Link>。
          </div>
        )}
        <main className="content" id="main">
          <Outlet />
        </main>
      </div>
      {canReport && <FeedbackModal open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />}
    </div>
  );
}
