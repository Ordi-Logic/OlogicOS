// Sondes personnalisées : valeur numérique extraite d'un événement du bus → série normalisée (collection `series`).
import { allBoards } from './store.js';

const index = new Map(); // eventName → [{ boardId, probe }]
const lastAt = new Map(); // `${boardId}:${probeId}` → ts
let off = null;

/** Lecture sûre d'un chemin pointé (`payload.state`, `payload.items[0].v`) dans l'enveloppe de l'événement. */
export function readPath(obj, path) {
  let cur = obj;
  for (const part of path.split('.')) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)(?:\[(\d{1,3})\])?$/.exec(part);
    if (!m) return undefined;
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, m[1])) return undefined;
    cur = cur[m[1]];
    if (m[2] !== undefined) { if (!Array.isArray(cur)) return undefined; cur = cur[Number(m[2])]; }
  }
  return cur;
}

export function toNumber(v) {
  if (typeof v === 'boolean') return null;
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

export async function rebuildIndex(ctx) {
  index.clear();
  for (const { instanceId, board } of await allBoards(ctx)) {
    for (const probe of board.probes ?? []) {
      if (!index.has(probe.eventName)) index.set(probe.eventName, []);
      index.get(probe.eventName).push({ boardId: instanceId, probe });
    }
  }
}

/** Traite un événement du bus ; retourne le nombre de points écrits (testable sans bus). */
export async function handleEvent(ctx, ev, now = Date.now()) {
  if (!ev?.type || ev.moduleId === ctx.moduleId) return 0;
  const targets = index.get(ev.type);
  if (!targets) return 0;
  let n = 0;
  for (const { boardId, probe } of targets) {
    if (probe.filter && String(readPath(ev, probe.filter.path)) !== probe.filter.equals) continue;
    const v = toNumber(readPath(ev, probe.jsonPath));
    if (v === null) continue;
    const k = `${boardId}:${probe.id}`;
    if (now - (lastAt.get(k) ?? 0) < probe.minIntervalSec * 1000) continue;
    lastAt.set(k, now);
    try { await ctx.db.forInstance(boardId).collection('series').insertOne({ probeId: probe.id, ts: new Date(now), v }); n++; } catch { /* best-effort */ }
  }
  return n;
}

export async function startProbes(ctx) {
  await rebuildIndex(ctx).catch(() => {});
  off?.();
  off = ctx.events.onAny((ev) => handleEvent(ctx, ev));
}

export const stopProbes = () => { off?.(); off = null; index.clear(); lastAt.clear(); };
