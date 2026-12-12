/** 免註冊體驗：現場掃 QR code 的人按一下就進入示範課程 */
import { useState } from 'react';
import { useAuth } from '../auth';
import { useToast } from '../ui';

export default function GuestButton({ className = 'btn btn-primary btn-lg', children = '免註冊，直接體驗' }) {
  const { enterAsGuest } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const enter = async () => {
    setBusy(true);
    try {
      await enterAsGuest();
    } catch (err) {
      toast.error(err.message);
      setBusy(false);
    }
  };
  return <button type="button" className={className} disabled={busy} onClick={enter}>{busy ? '準備中…' : children}</button>;
}
