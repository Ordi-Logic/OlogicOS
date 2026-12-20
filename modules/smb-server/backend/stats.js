/** Statistiques SMB : compteurs en mémoire par minute (aucune E/S sur le chemin chaud), écrits dans `stats` ; aucune IP ni compte en clair. */
const minuteOf = (t) => Math.floor(t / 60_000) * 60_000;
const empty = (ts) => ({ ts, connections: 0, authOk: 0, authFail: 0, guest: 0, readBytes: 0, writeBytes: 0, ops: 0, peak: 0 });

export function createStats({ now = Date.now } = {}) {
  let win = empty(minuteOf(now()));
  let active = 0;
  const done = [];
  const roll = () => { const m = minuteOf(now()); if (m !== win.ts) { done.push(win); win = empty(m); win.peak = active; } };
  const bump = (k, n = 1) => { roll(); win[k] += n; };
  const doc = (w) => ({ ...w, ts: new Date(w.ts) });
  return {
    open() { active++; bump('connections'); if (active > win.peak) win.peak = active; },
    close() { active = Math.max(0, active - 1); },
    auth({ ok, guest }) { bump(ok ? 'authOk' : 'authFail'); if (ok && guest) bump('guest'); },
    read: (n) => bump('readBytes', n),
    write: (n) => bump('writeBytes', n),
    op: () => bump('ops'),
    active: () => active,
    current() { roll(); return doc(win); },
    pending: () => done.filter((w) => w.ops || w.connections).map(doc),
    drain({ all = false } = {}) {
      roll();
      const wins = done.splice(0);
      if (all && (win.ops || win.connections)) { wins.push(win); win = empty(win.ts); }
      return wins.filter((w) => w.ops || w.connections || w.authFail).map(doc);
    },
  };
}

export function aggregate(docs, { stepMs = 60_000 } = {}) {
  const series = new Map();
  const total = { connections: 0, authOk: 0, authFail: 0, guest: 0, readBytes: 0, writeBytes: 0, ops: 0, peak: 0 };
  for (const d of docs) {
    const t = Math.floor(new Date(d.ts).getTime() / stepMs) * stepMs;
    const s = series.get(t) ?? { t, connections: 0, readBytes: 0, writeBytes: 0, authFail: 0 };
    s.connections += d.connections; s.readBytes += d.readBytes; s.writeBytes += d.writeBytes; s.authFail += d.authFail;
    series.set(t, s);
    for (const k of Object.keys(total)) total[k] = k === 'peak' ? Math.max(total.peak, d.peak ?? 0) : total[k] + (d[k] ?? 0);
  }
  return { series: [...series.values()].sort((a, b) => a.t - b.t), totals: total };
}
