// Lectures et actions OPNsense partagées entre les routes HTTP et les outils MCP.
import { OpnError, UUID, SERVICE } from './client.js';
import { normRules, normAliases, normLeases, normArp, normLogs, normServices } from './collectors.js';

export const need = (re, v) => { if (typeof v !== 'string' || !re.test(v)) throw new OpnError('invalid_input'); return v; };
export const checkUuid = (v) => need(UUID, v);
export const ENUM = (list, v) => { if (!list.includes(v)) throw new OpnError('invalid_input'); return v; };
export const TXT = (v, max = 255) => { if (v === undefined || v === null) return ''; if (typeof v !== 'string' || v.length > max || /[\r\n]/.test(v)) throw new OpnError('invalid_input'); return v; };
const bit = (b) => (b === false ? '0' : '1');

function checkResult(r) {
  if (r?.result === 'failed' || r?.validations) throw Object.assign(new OpnError('VALIDATION', 422), { fields: Object.keys(r.validations ?? {}) });
  return r;
}

// ── Lecture ──────────────────────────────────────────────────────────────────────────────────
export async function listRules(api, { search = '', limit = 100, page = 1 } = {}) {
  const r = await api.post('firewall/filter/searchRule', { current: page, rowCount: Math.min(Math.max(limit, 1), 500), searchPhrase: String(search).slice(0, 100) });
  return normRules(r);
}
export const listAliases = async (api) => normAliases(await api.post('firewall/alias/searchItem', { current: 1, rowCount: 500, searchPhrase: '' }));
export const listServices = async (api) => normServices(await api.post('core/service/search', { current: 1, rowCount: 500, searchPhrase: '' }));
export const listArp = async (api) => normArp(await api.get('diagnostics/interface/getArp'));
export const listLogs = async (api) => normLogs(await api.post('diagnostics/log/core/system', { current: 1, rowCount: 50, searchPhrase: '' }));
export const getFirmware = (api) => api.get('core/firmware/status');

/** Baux DHCP : Kea d'abord (OPNsense ≥ 24), puis ISC ; un backend absent (404) est ignoré. */
export async function listLeases(api) {
  const out = [];
  let reached = false;
  for (const [path, body] of [['kea/leases4/search', { current: 1, rowCount: 1000, searchPhrase: '' }], ['dhcpv4/leases/searchLease', { current: 1, rowCount: 1000, searchPhrase: '' }]]) {
    try { out.push(...normLeases(await api.post(path, body))); reached = true; } catch (e) { if (e.code !== 'NOT_FOUND') throw e; }
  }
  if (!reached) throw new OpnError('NOT_FOUND', 404);
  return [...new Map(out.map((l) => [`${l.address}|${l.mac}`, l])).values()];
}

// ── Actions ──────────────────────────────────────────────────────────────────────────────────
export async function toggleRule(api, uuid, enabled) {
  checkUuid(uuid);
  const r = await api.post(`firewall/filter/toggleRule/${uuid}/${enabled ? 1 : 0}`);
  return { uuid, enabled: r?.result ? /enabled/i.test(r.result) : !!enabled };
}
export const applyRules = async (api) => { await api.post('firewall/filter/apply'); return { applied: true }; };

export function buildRule(i = {}) {
  const net = (v) => need(/^[A-Za-z0-9_.:/!-]{1,128}$/, v ?? 'any');
  const port = (v) => need(/^[A-Za-z0-9_:-]{0,64}$/, v ?? '');
  return {
    enabled: bit(i.enabled), action: ENUM(['pass', 'block', 'reject'], i.action ?? 'pass'),
    interface: need(/^[a-z0-9_]{1,32}(,[a-z0-9_]{1,32})*$/, i.interface), direction: ENUM(['in', 'out'], i.direction ?? 'in'),
    ipprotocol: ENUM(['inet', 'inet6'], i.ipprotocol ?? 'inet'), protocol: need(/^[A-Za-z0-9/]{1,16}$/, i.protocol ?? 'any'),
    source_net: net(i.source_net), source_port: port(i.source_port), destination_net: net(i.destination_net), destination_port: port(i.destination_port),
    description: TXT(i.description),
  };
}
export async function createRule(api, input) { const r = checkResult(await api.post('firewall/filter/addRule', { rule: buildRule(input) })); return { uuid: r.uuid }; }
export async function updateRule(api, uuid, input) { checkUuid(uuid); checkResult(await api.post(`firewall/filter/setRule/${uuid}`, { rule: buildRule(input) })); return { uuid }; }

export function buildAlias(i = {}) {
  const content = Array.isArray(i.content) ? i.content : [];
  if (content.length > 1000) throw new OpnError('invalid_input');
  return {
    enabled: bit(i.enabled), name: need(/^[A-Za-z][A-Za-z0-9_]{0,31}$/, i.name), type: ENUM(['host', 'network', 'port', 'url'], i.type ?? 'host'),
    content: content.map((c) => TXT(c, 255)).join('\n'), description: TXT(i.description),
  };
}
export async function createAlias(api, input) { const r = checkResult(await api.post('firewall/alias/addItem', { alias: buildAlias(input) })); return { uuid: r.uuid }; }
export async function updateAlias(api, uuid, input) { checkUuid(uuid); checkResult(await api.post(`firewall/alias/setItem/${uuid}`, { alias: buildAlias(input) })); return { uuid }; }
export const applyAliases = async (api) => { await api.post('firewall/alias/reconfigure'); return { applied: true }; };

export async function serviceAction(api, name, action) {
  need(SERVICE, name); ENUM(['start', 'stop', 'restart'], action);
  await api.post(`core/service/${action}/${name}`);
  return { service: name, action };
}
export async function checkFirmware(api) { await api.post('core/firmware/check'); return { started: true }; }
export async function reboot(api, confirm) {
  if (confirm !== 'REBOOT') throw new OpnError('confirmation_required', 400);
  await api.post('core/system/reboot');
  return { rebooting: true };
}
