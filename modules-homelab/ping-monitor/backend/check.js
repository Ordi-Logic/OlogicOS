import net from 'node:net';
import dns from 'node:dns/promises';
import { execFile } from 'node:child_process';
import { pushSample, stateOf, statsOf } from './state.js';

const HOST = /^(?!-)[A-Za-z0-9.-]{1,253}$/; // nom d'hôte ou IPv4 ; refuse tout caractère de shell/URL
const DURATION = /^(\d+)(ms|s|m)$/;

export function parseTimeout(v, def = 5000) {
  const m = DURATION.exec(String(v ?? ''));
  if (!m) return def;
  const ms = Number(m[1]) * { ms: 1, s: 1000, m: 60000 }[m[2]];
  return Math.min(Math.max(ms, 200), 30000);
}

function tcpCheck(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const sock = net.connect({ host, port });
    const done = (r) => { sock.destroy(); resolve(r); };
    sock.setTimeout(timeoutMs, () => done({ ok: false, error: 'timeout' }));
    sock.once('connect', () => done({ ok: true, latencyMs: Date.now() - t0 }));
    sock.once('error', (e) => done({ ok: false, error: e.code ?? 'connect' }));
  });
}

function icmpCheck(host, timeoutMs) {
  return new Promise((resolve) => {
    // execFile (pas de shell) + hôte validé : aucune injection possible.
    execFile('ping', ['-c', '1', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), host], { timeout: timeoutMs + 1000 }, (err, stdout) => {
      if (err) return resolve({ ok: false, error: err.code === 'ENOENT' ? 'ping_unavailable' : 'unreachable' });
      const m = /time[=<]([\d.]+)/.exec(stdout);
      resolve({ ok: true, latencyMs: m ? Math.round(Number(m[1])) : null });
    });
  });
}

/** Exécute une vérification. Ne lève jamais : un échec de la cible est un résultat, pas une exception. */
export async function runCheck(config, ctx) {
  const { kind, host } = config;
  const timeoutMs = parseTimeout(config.timeout);
  if (!['http', 'https', 'tcp', 'icmp'].includes(kind) || typeof host !== 'string' || !HOST.test(host)) return { ok: false, error: 'invalid_target' };
  const port = config.port ? Number(config.port) : undefined;
  if (kind === 'tcp') return port ? tcpCheck(host, port, timeoutMs) : { ok: false, error: 'port_required' };
  if (kind === 'icmp') return icmpCheck(host, timeoutMs);
  const t0 = Date.now();
  try {
    const res = await ctx.connectors.rest.request({
      baseUrl: `${kind}://${host}${port ? `:${port}` : ''}`,
      path: typeof config.path === 'string' ? config.path.replace(/^\/+/, '') : '',
      method: 'GET', timeoutMs, insecure: config.insecure === true, maxBytes: 64 * 1024, responseType: 'text',
    });
    return res.status < 400 ? { ok: true, latencyMs: res.ms ?? Date.now() - t0, httpStatus: res.status } : { ok: false, error: `http_${res.status}`, httpStatus: res.status };
  } catch (e) {
    return { ok: false, error: e.code ?? 'error' }; // code du connecteur (TIMEOUT, CONNECT, TLS…), jamais le message brut
  }
}

/** IPv4 jamais sondable à la demande : boucle locale, link-local (métadonnées cloud), 0/8, multicast/réservé. */
export function isForbiddenIp(ip) {
  const [a, b] = String(ip).split('.').map(Number);
  return a === 0 || a === 127 || a >= 224 || (a === 169 && b === 254);
}

/** Vérification ponctuelle d'une cible fournie par l'appelant : aucune instance, aucun échantillon, aucun événement. */
export async function probeTarget(args, ctx, { lookup = dns.lookup } = {}) {
  const { kind = 'icmp', host } = args;
  if (typeof host !== 'string' || !HOST.test(host)) return { ok: false, error: 'invalid_target' };
  let address;
  try {
    const addrs = await lookup(host, { family: 4, all: true });
    if (addrs.some((a) => isForbiddenIp(a.address))) return { ok: false, error: 'forbidden_target' };
    address = addrs[0]?.address;
  } catch { /* traité ci-dessous */ }
  if (!address) return { ok: false, error: 'dns_failed' };
  // ICMP/TCP visent l'adresse déjà contrôlée ; HTTP(S) garde le nom (Host/SNI), sans suivi de redirection.
  const r = await runCheck({ ...args, kind, host: kind === 'icmp' || kind === 'tcp' ? address : host }, ctx);
  return { kind, host, address, ...r };
}

/** Vérifie, enregistre l'échantillon, calcule l'état et émet les événements. */
export async function performCheck(instance, ctx) {
  const cfg = instance.config ?? {};
  const r = await runCheck(cfg, ctx);
  const warnMs = Number(cfg.warnMs) || 500;
  const threshold = Math.max(1, Number(cfg.failThreshold) || 2);
  const sample = { ts: new Date().toISOString(), ok: r.ok, latencyMs: r.latencyMs ?? null, ...(r.error ? { error: r.error } : {}) };
  const st = pushSample(instance.id, sample);
  const prev = st.status;

  if (r.ok) { st.failures = 0; st.status = r.latencyMs != null && r.latencyMs > warnMs ? 'degraded' : 'ok'; }
  else { st.failures += 1; st.status = st.failures >= threshold ? 'down' : 'degraded'; }

  const base = { kind: cfg.kind, host: cfg.host };
  ctx.events.emit('ping-monitor.sample', { ...sample, status: st.status }, { instanceId: instance.id, severity: 'info' });
  if (st.status === 'down' && prev !== 'down') ctx.events.emit('ping-monitor.down', { ...base, reason: r.error }, { instanceId: instance.id, severity: 'warning', persist: true });
  if (prev === 'down' && st.status !== 'down') ctx.events.emit('ping-monitor.recovered', { ...base, latencyMs: r.latencyMs ?? null }, { instanceId: instance.id, severity: 'info', persist: true });

  return { status: st.status, sample, stats: statsOf(st.samples) };
}

export function snapshot(instanceId) {
  const st = stateOf(instanceId);
  return { status: st.status, last: st.samples.at(-1) ?? null, stats: statsOf(st.samples) };
}
