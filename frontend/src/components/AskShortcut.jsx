/** 手機、平板是單欄版面，提問區在影片和清單下面：提問區不在畫面上時，顯示一顆捲過去的按鈕（桌機由 CSS 隱藏） */
import { useEffect, useState } from 'react';

export default function AskShortcut({ targetRef }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = targetRef.current;
    if (!el) return undefined;
    const ob = new IntersectionObserver(([e]) => setVisible(!e.isIntersecting), { rootMargin: '0px 0px -120px 0px' });
    ob.observe(el);
    return () => ob.disconnect();
  }, [targetRef]);
  if (!visible) return null;
  return (
    <button type="button" className="btn btn-primary btn-lg ask-shortcut" onClick={() => targetRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
      💬 問 AI 助教
    </button>
  );
}
