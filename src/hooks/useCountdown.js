import { useEffect, useState } from 'react';

/** Live countdown to a timestamp. Returns {d,h,m,s,ended,label}. */
export function useCountdown(endTime) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!endTime) return undefined;
    const id = setInterval(() => tick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [endTime]);

  if (!endTime) return null;
  const diff = new Date(endTime).getTime() - Date.now();
  if (diff <= 0) return { ended: true, d: 0, h: 0, m: 0, s: 0, label: 'Ended' };
  const s = Math.floor(diff / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return {
    ended: false, d, h, m, s: sec,
    label: d > 0 ? `${d}d ${pad(h)}h ${pad(m)}m` : `${pad(h)}:${pad(m)}:${pad(sec)}`
  };
}
