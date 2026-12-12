import React, { useEffect, useState } from 'react';
import { LogoMark } from '../Brand';
import './brand.css';

const SESSION_KEY = 'bq-brand-intro';

/**
 * Full Brand Intro — plays once per session on the homepage.
 * Non-blocking overlay; respects prefers-reduced-motion.
 */
export default function BrandIntro() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (sessionStorage.getItem(SESSION_KEY)) return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      sessionStorage.setItem(SESSION_KEY, '1');
      return undefined;
    }
    setVisible(true);
    sessionStorage.setItem(SESSION_KEY, '1');
    const t = setTimeout(() => setVisible(false), 3100);
    return () => clearTimeout(t);
  }, []);

  if (!visible) return null;
  return (
    <div className="bq-intro" aria-hidden="true">
      <LogoMark className="bq-intro__mark" />
    </div>
  );
}
