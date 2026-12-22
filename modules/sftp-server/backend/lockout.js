/** Verrouillage progressif par (compte, IP) : 5 échecs → 30 s, puis doublement jusqu'à 15 min. En mémoire, borné. */
export function createLockout({ now = Date.now, free = 5, baseMs = 30_000, maxMs = 900_000, max = 5000 } = {}) {
  const m = new Map();
  const key = (user, ip) => `${String(user).toLowerCase()}|${ip}`;
  return {
    allowed(user, ip) { const e = m.get(key(user, ip)); return !e || e.until <= now(); },
    failure(user, ip) {
      const k = key(user, ip);
      const e = m.get(k) ?? { n: 0, until: 0 };
      e.n++;
      if (e.n >= free) e.until = now() + Math.min(maxMs, baseMs * 2 ** (e.n - free));
      if (!m.has(k) && m.size >= max) m.delete(m.keys().next().value);
      m.set(k, e);
    },
    success(user, ip) { m.delete(key(user, ip)); },
  };
}
