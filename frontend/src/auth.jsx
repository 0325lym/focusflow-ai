/**
 * 登入狀態（AuthContext）：
 * initializing（啟動中驗證 token）→ authenticated | anonymous；
 * invalid（token 失效，提示重新登入）；unavailable（伺服器無法連線，可重試）。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { get, post, getToken, setToken, onUnauthorized } from './api';

const AuthCtx = createContext(null);

export const ROLE_LABEL = { student: '學生', teacher: '教師', admin: '管理員' };
export const HOME_OF = { student: '/student/dashboard', teacher: '/teacher/dashboard', admin: '/admin/overview' };

export function AuthProvider({ children }) {
  const [status, setStatus] = useState('initializing');
  const [user, setUser] = useState(null);
  const [meta, setMeta] = useState(null);
  const [notice, setNotice] = useState(null);
  const [startPath, setStartPath] = useState(null); // 訪客進來後要直接打開的頁面

  const bootstrap = useCallback(async () => {
    setStatus('initializing');
    try {
      const m = await get('/meta');
      setMeta(m);
    } catch (e) {
      if (e.code === 'NETWORK_ERROR' || e.status >= 500) { setStatus('unavailable'); return; }
    }
    if (!getToken()) { setUser(null); setStatus('anonymous'); return; }
    try {
      const me = await get('/auth/me');
      setUser(me);
      setStatus('authenticated');
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        setToken(null);
        setUser(null);
        setNotice(e.message || '登入已失效，請重新登入');
        setStatus('anonymous');
      } else {
        setStatus('unavailable');
      }
    }
  }, []);

  useEffect(() => { bootstrap(); }, [bootstrap]);

  useEffect(() => {
    onUnauthorized((err) => {
      setToken(null);
      setUser(null);
      setNotice(err?.message || '登入已失效，請重新登入');
      setStatus('anonymous');
    });
  }, []);

  const login = useCallback(async ({ email, password, role, portal }) => {
    const r = await post('/auth/login', { email, password, role, portal });
    setToken(r.token);
    setUser(r.user);
    setNotice(null);
    setStatus('authenticated');
    return r.user;
  }, []);

  const register = useCallback(async (body) => {
    const r = await post('/auth/register', body);
    setToken(r.token);
    setUser(r.user);
    setStatus('authenticated');
    return r.user;
  }, []);

  /** 免註冊體驗：建立自己的訪客帳號，直接進入示範課程（由 App.jsx 的 PublicOnly 轉址） */
  const enterAsGuest = useCallback(async () => {
    const r = await post('/auth/guest', {});
    setToken(r.token);
    setUser(r.user);
    setNotice(null);
    setStartPath(`/student/courses/${r.courseId}`);
    setStatus('authenticated');
  }, []);

  const logout = useCallback(() => {
    setToken(null);
    setStartPath(null);
    setUser(null);
    setStatus('anonymous');
  }, []);

  const refreshUser = useCallback(async () => {
    const me = await get('/auth/me');
    setUser(me);
    return me;
  }, []);

  const value = useMemo(() => ({
    status, user, meta, notice, startPath, setNotice, login, register, enterAsGuest, logout, refreshUser, setUser, retry: bootstrap,
  }), [status, user, meta, notice, startPath, login, register, enterAsGuest, logout, refreshUser, bootstrap]);

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth() {
  const v = useContext(AuthCtx);
  if (!v) throw new Error('useAuth must be used inside AuthProvider');
  return v;
}
