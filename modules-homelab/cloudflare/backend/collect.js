// Collecte d'une instance Cloudflare : validité du jeton, zones, volumétrie DNS, tunnels, DDNS.
// Une cible injoignable est un *résultat* ({status:'down'}), jamais une exception.
import { createClient } from './client.js';
import { pickZone } from './dns.js';
import { listTunnels } from './security.js';
import { runDdns, parseNames } from './ddns.js';
import { stateOf, persistSnapshot } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const MAX_ZONES = 25;
const CONFIG_ERRORS = new Set(['AUTH', 'FORBIDDEN']);
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));
const EXPIRY_WARN_MS = 7 * 86_400_000;

function transitions(snap, ctx, instance, st) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  const seen = new Set();
  for (const z of snap.zones) {
    seen.add(z.id);
    const prev = st.zonePrev.get(z.id);
    if (prev !== undefined && prev !== z.status) emit('cloudflare.zone.status-changed', { zone: z.name, from: prev, to: z.status }, z.status === 'active' ? 'info' : 'warning');
    st.zonePrev.set(z.id, z.status);
  }
  for (const k of st.zonePrev.keys()) if (!seen.has(k)) st.zonePrev.delete(k);
  if (snap.tunnels) {
    const tseen = new Set();
    for (const t of snap.tunnels) {
      tseen.add(t.id);
      const prev = st.tunnelPrev.get(t.id);
      if (t.status === 'down' && prev !== 'down') emit('cloudflare.tunnel.down', { tunnel: t.name }, 'warning');
      else if (t.status === 'healthy' && prev === 'down') emit('cloudflare.tunnel.recovered', { tunnel: t.name }, 'info');
      st.tunnelPrev.set(t.id, t.status);
    }
    for (const k of st.tunnelPrev.keys()) if (!tseen.has(k)) st.tunnelPrev.delete(k);
  }
  const exp = snap.token?.expiresOn ? Date.parse(snap.token.expiresOn) : NaN;
  if (Number.isFinite(exp) && exp - Date.now() < EXPIRY_WARN_MS) {
    if (!st.expiryAlerted) { st.expiryAlerted = true; emit('cloudflare.token.expiring', { expiresOn: snap.token.expiresOn }, 'warning'); }
  } else if (st.expiryAlerted) { st.expiryAlerted = false; emit('cloudflare.token.recovered', {}, 'info'); }
}

/** Collecte une instance. Le scheduler tourne à tick fixe (30 s) ; on saute les ticks trop rapprochés (`pollingIntervalSec`). */
export function collect(instance, ctx, opts = {}) {
  const st = stateOf(instance.id);
  if (st.running) return st.running;
  st.running = run(instance, ctx, st, opts).finally(() => { st.running = null; });
  return st.running;
}

async function run(instance, ctx, st, { signal, force = false } = {}) {
  const cfg = instance.config ?? {};
  const every = Math.min(Math.max(Number(cfg.pollingIntervalSec) || 300, 60), 3600) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  st.lastAt = now;

  let api;
  try { api = createClient(cfg, ctx, { key: instance.id, signal }); } catch (e) { return finish(instance, ctx, st, 'down', e.code ?? 'AUTH', null); }

  const zonesR = await wrap(api.list('zones', {}, 200));
  if (!zonesR.ok) {
    if (CONFIG_ERRORS.has(zonesR.code)) return finish(instance, ctx, st, 'down', zonesR.code, null);
    st.failures++;
    return finish(instance, ctx, st, st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded', zonesR.code, null);
  }
  st.failures = 0;
  const unavailable = [];
  const note = (section, r) => { if (!r.ok) unavailable.push({ section, code: r.code }); return r.ok; };
  const prev = st.snapshot;

  const zones = zonesR.v.map(pickZone);
  for (const z of zones.slice(0, MAX_ZONES)) {
    if (signal?.aborted) break;
    const r = await wrap(api.call('GET', `zones/${z.id}/dns_records`, { query: { per_page: 1 } }));
    z.records = r.ok ? Number(r.v.info?.total_count) || 0 : (prev?.zones?.find((p) => p.id === z.id)?.records ?? null);
  }

  // Jeton : validité + expiration (échec = silencieux, certains jetons de compte n'exposent pas ce point).
  const verifyPath = /^[0-9a-f]{32}$/i.test(String(cfg.accountId ?? '')) ? `accounts/${cfg.accountId}/tokens/verify` : 'user/tokens/verify';
  const verify = await wrap(api.call('GET', verifyPath));
  const token = verify.ok ? { status: String(verify.v.result?.status ?? 'unknown').slice(0, 20), expiresOn: verify.v.result?.expires_on ? String(verify.v.result.expires_on).slice(0, 40) : null } : (prev?.token ?? null);

  let tunnels = null;
  if (/^[0-9a-f]{32}$/i.test(String(cfg.accountId ?? ''))) {
    const r = await wrap(listTunnels(api, cfg.accountId));
    if (note('tunnels', r)) tunnels = r.v; else tunnels = prev?.tunnels ?? null;
  }

  let ddns = null;
  if (cfg.ddnsEnabled === true) {
    const r = await wrap(runDdns(instance, ctx, api));
    if (note('ddns', r)) ddns = { ts: new Date().toISOString(), ip: r.v.ip, results: r.v.results, error: r.v.error ?? null };
    else ddns = prev?.ddns ?? null;
    if (ddns?.results?.some((x) => x.status === 'failed' || x.status === 'not_found')) unavailable.push({ section: 'ddns', code: 'ddns_problem' });
  }

  const snap = {
    ts: new Date().toISOString(), status: unavailable.length ? 'degraded' : 'ok', token, zones, tunnels, ddns,
    counts: {
      zones: zones.length, activeZones: zones.filter((z) => z.status === 'active').length, records: zones.reduce((a, z) => a + (z.records ?? 0), 0),
      tunnels: tunnels?.length ?? null, tunnelsDown: tunnels ? tunnels.filter((t) => t.status === 'down').length : null, ddnsRecords: cfg.ddnsEnabled === true ? parseNames(cfg.ddnsRecords).length : 0,
    },
    unavailable,
  };
  transitions(snap, ctx, instance, st);
  return finish(instance, ctx, st, snap.status, null, snap);
}

async function finish(instance, ctx, st, status, error, snap) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  if (status === 'down' && st.prevStatus !== 'down') emit('cloudflare.down', { error }, 'warning');
  else if (status !== 'down' && st.prevStatus === 'down') emit('cloudflare.recovered', {}, 'info');
  st.prevStatus = status;
  const snapshot = snap ?? { ...(st.snapshot ?? {}), ts: new Date().toISOString(), status, ...(error ? { error } : {}) };
  if (snap) delete snapshot.error;
  st.snapshot = snapshot;
  await persistSnapshot(ctx, instance.id, snapshot);
  ctx.events.emit('cloudflare.metrics', { status, ...(snap ? { zones: snap.counts.zones, records: snap.counts.records, tunnelsDown: snap.counts.tunnelsDown } : { error }) }, { instanceId: instance.id, severity: 'info', persist: false });
  return { status, error: error ?? undefined };
}
