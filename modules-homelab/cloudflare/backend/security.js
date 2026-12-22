// Lecture seule : règles pare-feu/WAF, règles d'accès IP, journal d'audit, tunnels Zero Trust.
import { CfError, isId } from './client.js';

const s = (v, max = 300) => String(v ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, max);

export async function listFirewall(api, zone) {
  const rulesets = await api.list(`zones/${zone.id}/rulesets`, {}, 100).catch((e) => { if (e.code === 'FORBIDDEN' || e.code === 'NOT_FOUND') return []; throw e; });
  const custom = rulesets.filter((r) => ['http_request_firewall_custom', 'http_ratelimit', 'http_request_firewall_managed'].includes(r.phase)).slice(0, 10);
  const out = [];
  for (const rs of custom) {
    const { result } = await api.call('GET', `zones/${zone.id}/rulesets/${rs.id}`).catch(() => ({ result: null }));
    out.push({ id: s(rs.id, 32), name: s(rs.name, 100), phase: s(rs.phase, 40), rules: (result?.rules ?? []).slice(0, 100).map((r) => ({ id: s(r.id, 40), action: s(r.action, 30), expression: s(r.expression, 500), description: s(r.description, 150), enabled: r.enabled !== false })) });
  }
  const access = await api.list(`zones/${zone.id}/firewall/access_rules/rules`, {}, 100).catch(() => []);
  return {
    zone: zone.name, rulesets: out,
    accessRules: access.map((a) => ({ id: s(a.id, 32), mode: s(a.mode, 20), target: s(a.configuration?.target, 20), value: s(a.configuration?.value, 100), notes: s(a.notes, 150) })),
  };
}

export async function auditLog(api, accountId, { limit = 25, since } = {}) {
  if (!isId(accountId)) throw new CfError('no_account');
  const q = { per_page: Math.min(Math.max(Number(limit) || 25, 1), 100), direction: 'desc' };
  if (since) { const d = new Date(since); if (Number.isNaN(+d)) throw new CfError('invalid_input'); q.since = d.toISOString(); }
  const { result } = await api.call('GET', `accounts/${accountId}/audit_logs`, { query: q });
  return (Array.isArray(result) ? result : []).slice(0, q.per_page).map((a) => ({
    id: s(a.id, 40), when: s(a.when, 40), action: s(a.action?.type, 40), result: a.action?.result === true ? 'success' : 'failure',
    actor: s(a.actor?.email ?? a.actor?.type, 120), resource: s(a.resource?.type, 60), zone: s(a.zone?.name, 253) || null, ip: s(a.actor?.ip, 45),
  }));
}

/** Tunnels non supprimés. `status` : healthy | degraded | down | inactive. */
export async function listTunnels(api, accountId) {
  if (!isId(accountId)) throw new CfError('no_account');
  const rows = await api.list(`accounts/${accountId}/cfd_tunnel`, { is_deleted: false }, 200);
  return rows.map((t) => ({
    id: s(t.id, 40), name: s(t.name, 100), status: ['healthy', 'degraded', 'down', 'inactive'].includes(t.status) ? t.status : 'unknown',
    createdAt: s(t.created_at, 40), connections: (Array.isArray(t.connections) ? t.connections : []).slice(0, 8).map((c) => ({ colo: s(c.colo_name, 10), originIp: s(c.origin_ip, 45), version: s(c.client_version, 30), openedAt: s(c.opened_at, 40) })),
  }));
}
