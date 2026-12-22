/** Statistiques TFTP : compteurs en mémoire par minute (aucune E/S sur le chemin chaud), écrits dans `stats`. Aucune IP en clair. */
const minuteOf = (t) => Math.floor(t / 60_000) * 60_000;
const empty = (ts) => ({ ts, transfers: 0, reads: 0, writes: 0, errors: 0, denied: 0, readBytes: 0, writeBytes: 0, peak: 0 });
const BUSY = ['transfers', 'errors', 'denied'];

export function createStats({ now = Date.now } = {}) {
  let win = empty(minuteOf(now()));
  let active = 0;
  const done = [];
  const roll = () => { const m = minuteOf(now()); if (m !== win.ts) { done.push(win); win = empty(m); win.peak = active; } };
  const bump = (k, n = 1) => { roll(); win[k] += n; };
  const doc = (w) => ({ ...w, ts: new Date(w.ts) });
  const used = (w) => BUSY.some((k) => w[k]);
  return {
    open(kind) { active++; bump('transfers'); bump(kind === 'write' ? 'writes' : 'reads'); if (active > win.peak) win.peak = active; },
    close() { active = Math.max(0, active - 1); },
    error: () => bump('errors'),
    denied: () => bump('denied'),
    read: (n) => bump('readBytes', n),
    write: (n) => bump('writeBytes', n),
    active: () => active,
    current() { roll(); return doc(win); },
    pending: () => done.filter(used).map(doc),
    drain({ all = false } = {}) {
      roll();
      const wins = done.splice(0);
      if (all && used(win)) { wins.push(win); win = empty(win.ts); }
      return wins.filter(used).map(doc);
    },
  };
}

export function aggregate(docs, { stepMs = 60_000 } = {}) {
  const series = new Map();
  const total = { transfers: 0, reads: 0, writes: 0, errors: 0, denied: 0, readBytes: 0, writeBytes: 0, peak: 0 };
  for (const d of docs) {
    const t = Math.floor(new Date(d.ts).getTime() / stepMs) * stepMs;
    const s = series.get(t) ?? { t, transfers: 0, readBytes: 0, writeBytes: 0, errors: 0 };
    s.transfers += d.transfers; s.readBytes += d.readBytes; s.writeBytes += d.writeBytes; s.errors += d.errors;
    series.set(t, s);
    for (const k of Object.keys(total)) total[k] = k === 'peak' ? Math.max(total.peak, d.peak ?? 0) : total[k] + (d[k] ?? 0);
  }
  return { series: [...series.values()].sort((a, b) => a.t - b.t), totals: total };
}
