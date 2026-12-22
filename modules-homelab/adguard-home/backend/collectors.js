// Normalisation des réponses AdGuard Home (v0.107+). Fonctions pures : tolérantes aux champs absents ou de mauvais type.
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v) => num(v) ?? 0;
const round1 = (n) => Math.round(n * 10) / 10;
const str = (v, max = 253) => (typeof v === 'string' ? v.slice(0, max) : '');
const arr = (v) => (Array.isArray(v) ? v : []);
const STALE_MS = 7 * 86_400_000;

/** `[{ "example.org": 12 }, …]` → `[{ name, count }]` (clés AdGuard dynamiques). */
export function topList(v, max = 10) {
  return arr(v).slice(0, max).map((o) => {
    const [name, count] = Object.entries(o ?? {})[0] ?? ['', 0];
    return { name: str(name), count: int(count) };
  }).filter((x) => x.name);
}

export function normStatus(s, now = Date.now()) {
  if (typeof s !== 'object' || s === null) return null;
  // protection_disabled_duration : millisecondes restantes (0.107.x récents) ; anciens : protection_disabled_until (ISO).
  let pausedUntil = null;
  if (s.protection_enabled === false) {
    const d = num(s.protection_disabled_duration);
    if (d && d > 0) pausedUntil = new Date(now + d).toISOString();
    else if (typeof s.protection_disabled_until === 'string' && !Number.isNaN(Date.parse(s.protection_disabled_until))) pausedUntil = new Date(s.protection_disabled_until).toISOString();
  }
  return {
    version: str(s.version, 40) || null, running: s.running !== false, protectionEnabled: s.protection_enabled !== false, pausedUntil,
    dnsPort: num(s.dns_port), httpPort: num(s.http_port), language: str(s.language, 10) || null,
  };
}

export function normStats(s) {
  if (typeof s !== 'object' || s === null) return null;
  const queries = int(s.num_dns_queries);
  const filtered = int(s.num_blocked_filtering);
  const malware = int(s.num_replaced_safebrowsing);
  const parental = int(s.num_replaced_parental);
  const blocked = filtered + malware + parental; // les trois compteurs sont disjoints côté AdGuard
  const avg = num(s.avg_processing_time); // secondes
  const upstreamsAvg = new Map(topList(s.top_upstreams_avg_time, 50).map((x) => [x.name, x.count]));
  return {
    kpi: { queries, blocked, filtered, malware, parental, safeSearch: int(s.num_replaced_safesearch), blockedPct: queries ? round1((blocked / queries) * 100) : 0, avgMs: avg === null ? null : round1(avg * 1000) },
    series: { queries: arr(s.dns_queries).map(int), blocked: arr(s.blocked_filtering).map(int) },
    top: {
      domains: topList(s.top_queried_domains), blocked: topList(s.top_blocked_domains), clients: topList(s.top_clients),
      upstreams: topList(s.top_upstreams_responses).map((u) => ({ ...u, avgMs: upstreamsAvg.has(u.name) ? round1(upstreamsAvg.get(u.name) * 1000) : null })),
    },
  };
}

function normList(f, kind, now, staleMs = STALE_MS) {
  const t = typeof f?.last_updated === 'string' ? Date.parse(f.last_updated) : NaN;
  const valid = Number.isFinite(t) && t > Date.parse('2000-01-01');
  const enabled = f?.enabled !== false;
  return {
    id: String(f?.id ?? f?.url ?? ''), name: str(f?.name, 100), url: str(f?.url, 2048), kind, enabled, rulesCount: int(f?.rules_count),
    lastUpdated: valid ? new Date(t).toISOString() : null, stale: enabled && valid && now - t > staleMs,
  };
}

export function normFiltering(f, now = Date.now(), staleMs = STALE_MS) {
  if (typeof f !== 'object' || f === null) return null;
  const lists = [...arr(f.filters).map((x) => normList(x, 'block', now, staleMs)), ...arr(f.whitelist_filters).map((x) => normList(x, 'allow', now, staleMs))];
  const userRules = arr(f.user_rules).filter((r) => typeof r === 'string');
  return { enabled: f.enabled !== false, intervalH: num(f.interval), lists, userRules, rulesTotal: lists.filter((l) => l.enabled).reduce((a, l) => a + l.rulesCount, 0) + userRules.length };
}

/** Réponse de statut → clé de statut d'affichage. cached/rewritten/blocked/allowed. */
export function entryState(reason, cached) {
  const r = String(reason ?? '');
  if (/^Rewrite/.test(r) || r === 'FilteredSafeSearch') return 'rewritten';
  if (r === 'NotFilteredWhiteList') return 'allowed';
  if (/^Filtered/.test(r)) return 'blocked';
  return cached ? 'cache' : 'allowed';
}

export function normQueryLog(body) {
  const data = arr(body?.data);
  return {
    oldest: typeof body?.oldest === 'string' ? body.oldest : null,
    entries: data.map((e) => {
      const ms = Number.parseFloat(e?.elapsedMs);
      const rule = str(e?.rule ?? e?.rules?.[0]?.text, 300);
      return {
        time: str(e?.time, 40), domain: str(e?.question?.name), qtype: str(e?.question?.type, 10), client: str(e?.client, 64),
        clientName: str(e?.client_info?.name, 100) || null, state: entryState(e?.reason, e?.cached === true), reason: str(e?.reason, 40),
        rule: rule || null, upstream: str(e?.upstream, 200) || null, ms: Number.isFinite(ms) ? round1(ms) : null,
      };
    }),
  };
}

/** Snapshot normalisé (pure ; exportée pour les tests). `fast` = { status, stats, filtering } de résultats `{ ok, v | code }`. */
export function buildSnapshot({ fast, now = Date.now(), staleMs = STALE_MS }) {
  const v = (r) => (r?.ok ? r.v : undefined);
  const unavailable = Object.entries(fast).filter(([, r]) => !r.ok).map(([section, r]) => ({ section, code: r.code }));
  const st = normStatus(v(fast.status), now);
  const stats = normStats(v(fast.stats));
  const flt = normFiltering(v(fast.filtering), now, staleMs);
  const alerts = [];
  if (st && !st.running) alerts.push({ kind: 'dns-not-running', severity: 'critical' });
  if (st && !st.protectionEnabled) alerts.push({ kind: 'protection-off', severity: 'warning', pausedUntil: st.pausedUntil });
  for (const l of flt?.lists ?? []) if (l.stale) alerts.push({ kind: 'filter-outdated', id: l.id, severity: 'warning' });
  return {
    ts: new Date(now).toISOString(), status: alerts.some((a) => a.kind !== 'filter-outdated') || unavailable.length ? 'degraded' : 'ok',
    version: st?.version ?? null, running: st?.running ?? null, dnsPort: st?.dnsPort ?? null, httpPort: st?.httpPort ?? null,
    protection: st ? { enabled: st.protectionEnabled, pausedUntil: st.pausedUntil } : null,
    kpi: stats?.kpi ?? null, series: stats?.series ?? { queries: [], blocked: [] }, top: stats?.top ?? { domains: [], blocked: [], clients: [], upstreams: [] },
    filters: flt ? { enabled: flt.enabled, rulesTotal: flt.rulesTotal, userRulesCount: flt.userRules.length, lists: flt.lists } : null,
    alerts, unavailable,
  };
}
