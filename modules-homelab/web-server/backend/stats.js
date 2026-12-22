import { createHash } from 'node:crypto';

/**
 * Statistiques d'un site : compteurs en mémoire (O(1) par requête, aucune E/S sur le chemin chaud), vidés par minute dans la
 * collection `stats`. Les IP ne sont jamais stockées en clair pour les visiteurs uniques (empreinte salée, tronquée) ;
 * le « top IP » est réservé à l'admin à la lecture.
 */

export const BUCKETS_MS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, Infinity];
const TOP = 20;
const MAX_TRACK = 500;
const MAX_UNIQ = 5000;

const bucketOf = (ms) => { for (let i = 0; i < BUCKETS_MS.length; i++) if (ms <= BUCKETS_MS[i]) return i; return BUCKETS_MS.length - 1; };
const minuteOf = (t) => Math.floor(t / 60_000) * 60_000;

function bump(map, key, n, bytes) {
  const e = map.get(key);
  if (e) { e.n += n; e.bytes += bytes; return; }
  if (map.size >= MAX_TRACK) { // évince la plus petite entrée : borne mémoire contre un balayage de chemins
    let min = null; for (const [k, v] of map) if (!min || v.n < min.v.n) min = { k, v };
    if (min) map.delete(min.k);
  }
  map.set(key, { n, bytes });
}
const top = (map, k = TOP) => [...map].sort((a, b) => b[1].n - a[1].n).slice(0, k).map(([key, v]) => ({ key, n: v.n, bytes: v.bytes }));

function emptyWindow(ts) {
  return { ts, req: 0, bytes: 0, classes: { 2: 0, 3: 0, 4: 0, 5: 0 }, codes: {}, lat: new Array(BUCKETS_MS.length).fill(0), latSum: 0, https: 0, tls: {}, authFail: 0, denied: 0, notModified: 0, range: 0, peak: 0, paths: new Map(), files: new Map(), ips: new Map(), uniq: new Set() };
}

export function createStats({ salt = 'x', now = Date.now } = {}) {
  let win = emptyWindow(minuteOf(now()));
  let active = 0;
  const done = []; // fenêtres terminées en attente d'écriture
  const roll = () => { const m = minuteOf(now()); if (m !== win.ts) { done.push(win); win = emptyWindow(m); win.peak = active; } };
  const hashIp = (ip) => createHash('sha256').update(`${salt}|${ip}`).digest('base64url').slice(0, 11);

  return {
    start() { active++; roll(); if (active > win.peak) win.peak = active; },
    end() { active = Math.max(0, active - 1); },
    /** `r` : { status, bytes, ms, secure, tls, path, ip, denied, authFail, notModified, range, file } */
    record(r) {
      roll();
      const w = win;
      w.req++; w.bytes += r.bytes ?? 0;
      const cls = Math.floor(r.status / 100); if (w.classes[cls] !== undefined) w.classes[cls]++;
      w.codes[r.status] = (w.codes[r.status] ?? 0) + 1;
      const ms = Math.max(0, r.ms ?? 0); w.lat[bucketOf(ms)]++; w.latSum += ms;
      if (r.secure) { w.https++; if (r.tls) w.tls[r.tls] = (w.tls[r.tls] ?? 0) + 1; }
      if (r.authFail) w.authFail++;
      if (r.denied) w.denied++;
      if (r.notModified) w.notModified++;
      if (r.range) w.range++;
      if (r.path) bump(w.paths, r.path, 1, r.bytes ?? 0);
      if (r.file) bump(w.files, r.file, 1, r.bytes ?? 0);
      if (r.ip) { bump(w.ips, r.ip, 1, r.bytes ?? 0); if (w.uniq.size < MAX_UNIQ) w.uniq.add(hashIp(r.ip)); }
    },
    activeConnections: () => active,
    /** Fenêtres closes (et la courante si `all`) sous forme de documents prêts à insérer. */
    drain({ all = false } = {}) {
      roll();
      const wins = done.splice(0);
      if (all && win.req > 0) { wins.push(win); win = emptyWindow(win.ts); }
      return wins.filter((w) => w.req > 0).map(toDoc);
    },
    current: () => toDoc(win),
    /** Fenêtres closes pas encore écrites (visibles des requêtes de lecture). */
    pending: () => done.filter((w) => w.req > 0).map(toDoc),
  };
}

function toDoc(w) {
  return {
    ts: new Date(w.ts), req: w.req, bytes: w.bytes, classes: { ...w.classes }, codes: { ...w.codes }, lat: [...w.lat], latSum: Math.round(w.latSum),
    https: w.https, tls: { ...w.tls }, authFail: w.authFail, denied: w.denied, notModified: w.notModified, range: w.range, peak: w.peak,
    paths: top(w.paths), files: top(w.files), ips: top(w.ips, 10), uniq: [...w.uniq].slice(0, MAX_UNIQ),
  };
}

/** Percentile (0–1) approximatif depuis l'histogramme fusionné : borne haute du seau. */
export function percentile(lat, p) {
  const total = lat.reduce((a, b) => a + b, 0);
  if (!total) return null;
  let acc = 0; const target = total * p;
  for (let i = 0; i < lat.length; i++) { acc += lat[i]; if (acc >= target) return Number.isFinite(BUCKETS_MS[i]) ? BUCKETS_MS[i] : 10_000; }
  return null;
}

const mergeTop = (lists, k = TOP) => {
  const m = new Map();
  for (const l of lists) for (const e of l ?? []) { const c = m.get(e.key) ?? { n: 0, bytes: 0 }; c.n += e.n; c.bytes += e.bytes; m.set(e.key, c); }
  return top(m, k);
};

/** Agrège des documents `stats` (minutes) en séries par `stepMs` + totaux + tops. `withIps` : admin seulement. */
export function aggregate(docs, { stepMs = 60_000, withIps = false } = {}) {
  const series = new Map();
  const total = { req: 0, bytes: 0, classes: { 2: 0, 3: 0, 4: 0, 5: 0 }, lat: new Array(BUCKETS_MS.length).fill(0), latSum: 0, https: 0, authFail: 0, denied: 0, notModified: 0, range: 0, peak: 0, codes: {}, tls: {} };
  const uniq = new Set();
  for (const d of docs) {
    const t = Math.floor(new Date(d.ts).getTime() / stepMs) * stepMs;
    const s = series.get(t) ?? { t, req: 0, bytes: 0, errors4: 0, errors5: 0, lat: new Array(BUCKETS_MS.length).fill(0) };
    s.req += d.req; s.bytes += d.bytes; s.errors4 += d.classes?.[4] ?? 0; s.errors5 += d.classes?.[5] ?? 0;
    d.lat.forEach((n, i) => { s.lat[i] += n; total.lat[i] += n; });
    series.set(t, s);
    total.req += d.req; total.bytes += d.bytes; total.latSum += d.latSum; total.https += d.https; total.authFail += d.authFail; total.denied += d.denied;
    total.notModified += d.notModified; total.range += d.range; total.peak = Math.max(total.peak, d.peak ?? 0);
    for (const c of [2, 3, 4, 5]) total.classes[c] += d.classes?.[c] ?? 0;
    for (const [k, v] of Object.entries(d.codes ?? {})) total.codes[k] = (total.codes[k] ?? 0) + v;
    for (const [k, v] of Object.entries(d.tls ?? {})) total.tls[k] = (total.tls[k] ?? 0) + v;
    for (const u of d.uniq ?? []) uniq.add(u);
  }
  const out = {
    series: [...series.values()].sort((a, b) => a.t - b.t).map(({ lat, ...s }) => ({ ...s, p95: percentile(lat, 0.95) })),
    totals: { req: total.req, bytes: total.bytes, classes: total.classes, codes: total.codes, https: total.https, tls: total.tls, authFail: total.authFail, denied: total.denied, notModified: total.notModified, range: total.range, peakConnections: total.peak, uniqueVisitors: uniq.size, avgMs: total.req ? Math.round(total.latSum / total.req) : null, p50: percentile(total.lat, 0.5), p95: percentile(total.lat, 0.95), p99: percentile(total.lat, 0.99) },
    topPaths: mergeTop(docs.map((d) => d.paths)),
    topFiles: mergeTop(docs.map((d) => d.files)),
  };
  if (withIps) out.topIps = mergeTop(docs.map((d) => d.ips), 10);
  return out;
}
