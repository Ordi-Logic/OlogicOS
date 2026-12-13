import { useCallback, useEffect, useRef, useState } from 'react';

const HOLD_MS = 10_000;

/**
 * Index courant + défilement automatique.
 * Pause : survol/focus, onglet masqué, interaction récente (HOLD_MS) ou `autoPlay=false`.
 * Le minuteur est relancé à chaque changement d'index (une action manuelle repart d'un intervalle plein).
 */
export function useCarousel({ count, autoPlay, intervalSec }: { count: number; autoPlay: boolean; intervalSec: number }) {
  const [index, setIndexRaw] = useState(0);
  const [dir, setDir] = useState<1 | -1>(1);
  const [hover, setHover] = useState(false);
  const [held, setHeld] = useState(false);
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const safe = count > 0 ? Math.min(index, count - 1) : 0;

  useEffect(() => { if (index !== safe) setIndexRaw(safe); }, [index, safe]);
  useEffect(() => {
    const on = () => setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  useEffect(() => () => clearTimeout(holdTimer.current), []);

  const hold = useCallback(() => {
    setHeld(true);
    clearTimeout(holdTimer.current);
    holdTimer.current = setTimeout(() => setHeld(false), HOLD_MS);
  }, []);

  const goTo = useCallback((i: number, direction?: 1 | -1) => {
    if (count === 0) return;
    const n = ((i % count) + count) % count;
    setDir(direction ?? (n >= safe ? 1 : -1));
    setIndexRaw(n);
  }, [count, safe]);
  const next = useCallback(() => goTo(safe + 1, 1), [goTo, safe]);
  const prev = useCallback(() => goTo(safe - 1, -1), [goTo, safe]);

  const running = autoPlay && count > 1 && !hover && !held && !hidden;
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(next, Math.max(1, intervalSec) * 1000);
    return () => clearTimeout(t);
  }, [running, next, intervalSec]);

  return {
    index: safe, dir, running, goTo, next, prev, hold,
    hoverProps: { onMouseEnter: () => setHover(true), onMouseLeave: () => setHover(false), onFocus: () => setHover(true), onBlur: () => setHover(false) },
  };
}
