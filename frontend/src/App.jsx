import { Navigate, Route, Routes, useLocation, Link } from 'react-router-dom';
import { useAuth, HOME_OF, ROLE_LABEL } from './auth';
import { Loading, useDocumentTitle } from './ui';
import AppLayout from './layout/AppLayout';
import Landing from './pages/public/Landing';
import Login from './pages/public/Login';
import Register from './pages/public/Register';
import AdminLogin from './pages/public/AdminLogin';
import QrPage from './pages/public/QrPage';
import Profile from './pages/Profile';
import StudentDashboard from './pages/student/Dashboard';
import StudentCourses from './pages/student/Courses';
import CourseView from './pages/student/CourseView';
import LineBind from './pages/student/LineBind';
import ShortsWall from './pages/student/Shorts';
import TeacherDashboard from './pages/teacher/Dashboard';
import TeacherCourses from './pages/teacher/Courses';
import Upload from './pages/teacher/Upload';
import ShortScripts from './pages/teacher/ShortScripts';
import ShortReview from './pages/teacher/ShortReview';
import AdminOverview from './pages/admin/Overview';
import AdminUsers from './pages/admin/Users';
import AdminVideos from './pages/admin/Videos';
import AdminFeedback from './pages/admin/Feedback';
import AdminStats from './pages/admin/Stats';
import AdminEval from './pages/admin/Eval';
import LineSimulator from './pages/dev/LineSimulator';
import DevMail from './pages/dev/DevMail';

function Unavailable() {
  const { retry } = useAuth();
  useDocumentTitle('無法連線');
  return (
    <div className="center-page">
      <div className="card narrow">
        <h1>暫時無法連線到 FocusFlow</h1>
        <p className="muted">伺服器沒有回應，可能正在重新啟動或網路中斷。</p>
        <button type="button" className="btn btn-primary" onClick={retry}>重新連線</button>
      </div>
    </div>
  );
}

function Forbidden({ role }) {
  const { user } = useAuth();
  useDocumentTitle('沒有權限');
  return (
    <div className="center-page">
      <div className="card narrow">
        <h1>沒有權限瀏覽此頁面</h1>
        <p className="muted">這個頁面只開放給{ROLE_LABEL[role]}。你目前以{ROLE_LABEL[user?.role]}身分登入。</p>
        <Link className="btn btn-primary" to={HOME_OF[user?.role] || '/'}>回到我的首頁</Link>
      </div>
    </div>
  );
}

function RequireRole({ role, children }) {
  const { status, user } = useAuth();
  const loc = useLocation();
  if (status === 'initializing') return <div className="center-page"><Loading text="正在確認登入狀態…" /></div>;
  if (status === 'unavailable') return <Unavailable />;
  if (status !== 'authenticated' || !user) {
    return <Navigate to={role === 'admin' ? '/admin' : '/login'} replace state={{ from: loc.pathname + loc.search }} />;
  }
  if (user.role !== role) return <Forbidden role={role} />;
  return children;
}

function PublicOnly({ children, adminPortal = false }) {
  const { status, user, startPath } = useAuth();
  const loc = useLocation();
  if (status === 'initializing') return <div className="center-page"><Loading /></div>;
  if (status === 'unavailable') return <Unavailable />;
  if (status === 'authenticated' && user) {
    if (adminPortal && user.role !== 'admin') return children;
    // 登入成功的當下這裡就會轉址，所以目的地要在這裡決定：訪客的示範課程 → 登入前要看的頁面 → 儀表板
    const from = loc.state?.from;
    const dest = startPath || (from?.startsWith(`/${user.role}/`) ? from : HOME_OF[user.role]);
    return <Navigate to={dest} replace />;
  }
  return children;
}

function DevOnly({ children }) {
  const { meta, status } = useAuth();
  if (status === 'initializing') return <div className="center-page"><Loading /></div>;
  if (!meta?.features?.devTools) return <NotFound />;
  return children;
}

function NotFound() {
  useDocumentTitle('找不到頁面');
  return (
    <div className="center-page">
      <div className="card narrow">
        <h1>找不到這個頁面</h1>
        <p className="muted">網址可能有誤，或頁面已經移除。</p>
        <Link className="btn btn-primary" to="/">回到首頁</Link>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<PublicOnly><Landing /></PublicOnly>} />
      <Route path="/login" element={<PublicOnly><Login /></PublicOnly>} />
      <Route path="/register" element={<PublicOnly><Register /></PublicOnly>} />
      <Route path="/qr" element={<QrPage />} />
      <Route path="/admin" element={<PublicOnly adminPortal><AdminLogin /></PublicOnly>} />

      <Route path="/student" element={<RequireRole role="student"><AppLayout /></RequireRole>}>
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<StudentDashboard />} />
        <Route path="courses" element={<StudentCourses />} />
        <Route path="courses/:courseId" element={<CourseView />} />
        <Route path="line" element={<LineBind />} />
        <Route path="shorts" element={<ShortsWall />} />
        <Route path="profile" element={<Profile />} />
      </Route>

      <Route path="/teacher" element={<RequireRole role="teacher"><AppLayout /></RequireRole>}>
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<TeacherDashboard />} />
        <Route path="courses" element={<TeacherCourses />} />
        <Route path="courses/:courseId/preview" element={<CourseView manage />} />
        <Route path="upload" element={<Upload />} />
        <Route path="short-scripts" element={<ShortScripts />} />
        <Route path="short-review" element={<ShortReview />} />
        <Route path="profile" element={<Profile />} />
      </Route>

      <Route element={<RequireRole role="admin"><AppLayout /></RequireRole>}>
        <Route path="/admin/overview" element={<AdminOverview />} />
        <Route path="/admin/users" element={<AdminUsers />} />
        <Route path="/admin/courses" element={<TeacherCourses admin />} />
        <Route path="/admin/courses/:courseId/preview" element={<CourseView manage />} />
        <Route path="/admin/videos" element={<AdminVideos />} />
        <Route path="/admin/upload" element={<Upload />} />
        <Route path="/admin/feedback" element={<AdminFeedback />} />
        <Route path="/admin/stats" element={<AdminStats />} />
        <Route path="/admin/eval" element={<AdminEval />} />
        <Route path="/admin/short-scripts" element={<ShortScripts />} />
        <Route path="/admin/short-review" element={<ShortReview />} />
        <Route path="/admin/profile" element={<Profile />} />
      </Route>

      <Route path="/dev/line" element={<DevOnly><LineSimulator /></DevOnly>} />
      <Route path="/dev/mail" element={<DevOnly><DevMail /></DevOnly>} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
