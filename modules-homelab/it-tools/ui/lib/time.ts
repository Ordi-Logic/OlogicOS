import { ToolError } from './cidr';

export const ZONE = 'America/Toronto';
export type TimeInput = 'auto' | 'seconds' | 'millis' | 'iso' | 'local';

function partsIn(ms: number, timeZone: string) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return Object.fromEntries(f.formatToParts(ms).map((p) => [p.type, p.value])) as Record<string, string>;
}
export function formatInZone(ms: number, timeZone = ZONE): string {
  const p = partsIn(ms, timeZone);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
const offsetAt = (ms: number, timeZone: string) => {
  const p = partsIn(ms, timeZone);
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
};

/** Heure murale `YYYY-MM-DD HH:mm[:ss]` dans un fuseau → epoch ms. Une heure inexistante (passage à l'heure d'été) est refusée. */
export function zonedToEpoch(text: string, timeZone = ZONE): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
  if (!m) throw new ToolError('invalidDate');
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  const expected = `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6] ?? '00'}`;
  // Essaie les deux décalages possibles autour d'un changement d'heure ; en cas d'ambiguïté, la première occurrence.
  const candidates = [wall - offsetAt(wall - 86_400_000, timeZone), wall - offsetAt(wall + 86_400_000, timeZone)].sort((a, b) => a - b);
  for (const c of candidates) if (formatInZone(c, timeZone) === expected) return c;
  throw new ToolError('invalidDate');
}

export function toEpochMs(text: string, mode: TimeInput): number {
  const t = text.trim();
  let ms: number;
  if (mode === 'local') return zonedToEpoch(t);
  if (mode === 'iso' || (mode === 'auto' && !/^-?\d+(\.\d+)?$/.test(t))) {
    if (mode === 'auto' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(t)) return zonedToEpoch(t);
    if (!/^\d{4}-\d{2}-\d{2}/.test(t)) throw new ToolError('invalidDate');
    ms = Date.parse(t);
  } else {
    if (!/^-?\d+(\.\d+)?$/.test(t)) throw new ToolError('invalidDate');
    const n = Number(t);
    ms = mode === 'seconds' || (mode === 'auto' && Math.abs(n) < 1e11) ? n * 1000 : n;
  }
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) throw new ToolError('invalidDate');
  return Math.trunc(ms);
}
