import { useCallback, useEffect, useState } from 'react';

const KEY = 'bq_watchlist';
const EVENT = 'bq-watchlist-change';

function read() {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; }
}

/** Client-side watchlist (per-browser). Real per-user watchlist needs a backend table. */
export function useWatchlist() {
  const [ids, setIds] = useState(read);

  useEffect(() => {
    const sync = () => setIds(read());
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const toggle = useCallback((id) => {
    const cur = read();
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    localStorage.setItem(KEY, JSON.stringify(next));
    window.dispatchEvent(new Event(EVENT));
    return next.includes(id);
  }, []);

  const has = useCallback((id) => ids.includes(id), [ids]);
  return { ids, has, toggle };
}
