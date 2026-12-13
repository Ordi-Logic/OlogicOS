const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** "30s" → 30000. Lève si le format est invalide. */
export function parseDuration(str) {
  const m = /^(\d+)(ms|s|m|h|d)$/.exec(String(str));
  if (!m) throw new Error(`Durée invalide : ${str}`);
  return Number(m[1]) * UNITS[m[2]];
}
