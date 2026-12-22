// Cron 5 champs (minute heure jour-du-mois mois jour-de-semaine), fuseau du serveur. Sans dépendance.
const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

function parseField(src, [lo, hi]) {
  const set = new Set();
  for (const part of src.split(',')) {
    const m = /^(\*|\d{1,2}(?:-\d{1,2})?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!m) throw new Error('CRON_INVALID');
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (step < 1) throw new Error('CRON_INVALID');
    let a; let b;
    if (m[1] === '*') { a = lo; b = hi; }
    else { const [x, y] = m[1].split('-').map(Number); a = x; b = y ?? (m[2] === undefined ? x : hi); }
    if (a < lo || b > hi || a > b) throw new Error('CRON_INVALID');
    for (let v = a; v <= b; v += step) set.add(v);
  }
  return set;
}

export function parseCron(expr) {
  const f = String(expr).trim().split(/\s+/);
  if (f.length !== 5) throw new Error('CRON_INVALID');
  const [minute, hour, dom, month, dow] = f.map((x, i) => parseField(x, RANGES[i]));
  if (dow.has(7)) { dow.delete(7); dow.add(0); }
  return { minute, hour, dom, month, dow, domStar: f[2] === '*', dowStar: f[4] === '*' };
}

const dayMatches = (c, d) => {
  const a = c.dom.has(d.getDate()); const b = c.dow.has(d.getDay());
  if (c.domStar && c.dowStar) return true;
  if (c.domStar) return b;
  if (c.dowStar) return a;
  return a || b; // sémantique Vixie : OU quand les deux sont restreints
};

/** Prochaine occurrence STRICTEMENT après `from` (Date), ou null si aucune dans 5 ans. */
export function nextAfter(cron, from = new Date()) {
  const c = typeof cron === 'string' ? parseCron(cron) : cron;
  const d = new Date(from.getTime());
  d.setSeconds(0, 0); d.setMinutes(d.getMinutes() + 1);
  const limit = from.getTime() + 5 * 366 * 86_400_000;
  while (d.getTime() < limit) {
    if (!c.month.has(d.getMonth() + 1)) { d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); continue; }
    if (!dayMatches(c, d)) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
    if (!c.hour.has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
    if (!c.minute.has(d.getMinutes())) { d.setMinutes(d.getMinutes() + 1, 0, 0); continue; }
    return d;
  }
  return null;
}

/** Prochaines occurrences (ISO) d'une expression, ou null si elle est invalide. */
export function nextRuns(expr, count = 5) {
  let parsed;
  try { parsed = parseCron(expr); } catch { return null; }
  const out = [];
  let from = new Date();
  while (out.length < count) {
    const d = nextAfter(parsed, from);
    if (!d) break;
    out.push(d.toISOString());
    from = d;
  }
  return out;
}
