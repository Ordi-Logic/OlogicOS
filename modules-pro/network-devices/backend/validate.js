// Validation des entrées avant tout envoi vers un équipement : rien de variable ne part en CLI sans passer ici.
export class NetError extends Error {
  constructor(code, details) { super(code); this.code = code; if (details) this.details = details; }
}

export const DEVICE_TYPES = ['switch', 'l3-switch', 'router'];
export const OS_FAMILIES = ['cisco-ios', 'cisco-sxb-cli', 'omada-cli', 'snmp-generic'];
export const PORT_ROLES = ['access', 'uplink', 'wan-routed', 'combo'];
export const MEDIA = ['rj45', 'sfp', 'sfp+', 'combo'];
export const PROTOCOL_PRIORITIES = ['ssh+snmp', 'snmp-only', 'telnet+snmp'];
export const CAPS = ['supportsSshCli', 'supportsTelnet', 'supportsSnmp', 'supportsPoe', 'supportsVlanConfig', 'supportsSaveConfig', 'supportsRoutingTable', 'supportsTunnels', 'supportsNat'];
export const ACTIONS = ['shutdown', 'noShutdown', 'setVlan', 'poeOff', 'poeAuto', 'save', 'runningConfig'];

// ── Valeurs DHCP (chaque valeur est validée avant d'être rendue dans une commande) ───────────────────────
const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
export const HOSTNAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,30}[A-Za-z0-9])?$/;
const isIp = (v) => typeof v === 'string' && IPV4_RE.test(v);
export const checkIp = (v) => { if (!isIp(v)) throw bad(); return v; };
/** Masque réseau décimal pointé contigu (255.255.255.0). */
export const checkMask = (v) => {
  if (!isIp(v)) throw bad();
  const n = v.split('.').reduce((a, o) => (a * 256) + Number(o), 0);
  const inv = (~n) >>> 0; // masque contigu ⇔ complément de la forme 2^k − 1
  if (n === 0 || (inv & (inv + 1)) !== 0) throw bad();
  return v;
};
export const checkMac = (v) => { const m = typeof v === 'string' ? v.toLowerCase().replace(/[^0-9a-f]/g, '') : ''; if (m.length !== 12 || (typeof v === 'string' && /[^0-9a-fA-F:.-]/.test(v))) throw bad(); return m.match(/../g).join(':'); };
export const checkHostname = (v) => { if (typeof v !== 'string' || !HOSTNAME_RE.test(v)) throw bad(); return v; };
export const macCisco = (mac) => { const h = checkMac(mac).replaceAll(':', ''); return `${h.slice(0, 4)}.${h.slice(4, 8)}.${h.slice(8)}`; };

const HOST = /^(?!-)[A-Za-z0-9.-]{1,253}$/;
const IPV6 = /^[0-9a-fA-F:]{2,45}$/;
const USER = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;
export const MODEL_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
/** Nom d'interface CLI : gi1, Gi1/0/1, Te1/1/1, Gi0/0/0, Tunnel0. */
export const IFACE = /^[A-Za-z]{2,6}[0-9]+(\/[0-9]+){0,3}$/;

const bad = (code = 'invalid_input', details) => new NetError(code, details);

export const checkIface = (v) => { if (typeof v !== 'string' || v.length > 32 || !IFACE.test(v)) throw bad(); return v; };
export function checkVlan(v) {
  const n = typeof v === 'string' && /^\d{1,4}$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || n < 1 || n > 4094) throw bad();
  return n;
}
export function checkSeconds(v, lo = 1, hi = 30) {
  const n = typeof v === 'string' && /^\d{1,3}$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || n < lo || n > hi) throw bad();
  return n;
}

// ── Templates de commande ───────────────────────────────────────────────────────────────
const PLACEHOLDERS = {
  iface: checkIface, ifnum: (v) => { if (!/^[0-9]+(\/[0-9]+){0,3}$/.test(v)) throw bad(); return v; }, vlan: checkVlan, seconds: checkSeconds,
  ip: checkIp, mask: checkMask, mac: checkMac, maccisco: macCisco, pool: checkHostname,
};
const FORBIDDEN = /[\0\r\n;|?!`$\\<>&]/;
// Verbes destructifs ou touchant aux comptes : refusés même dans une surcharge saisie par un admin.
const DANGEROUS = /^\s*(no\s+)?(reload|erase|delete|format|debug|crypto|username|enable\s+(secret|password)|snmp-server|aaa|line|ip\s+ssh|boot|write\s+erase|copy\s+\S+\s+(tftp|ftp|scp|http)|archive|tclsh|redundancy|license)\b/i;

/** Un template ne contient que du texte sûr et des placeholders connus. Lève NetError('invalid_template'). */
export function checkTemplate(tpl) {
  if (typeof tpl !== 'string' || !tpl.trim() || tpl.length > 200 || FORBIDDEN.test(tpl) || DANGEROUS.test(tpl)) throw bad('invalid_template');
  const stripped = tpl.replace(/\{([a-z]+)\}/g, (m, k) => { if (!PLACEHOLDERS[k]) throw bad('invalid_template'); return ''; });
  if (/[{}]/.test(stripped)) throw bad('invalid_template');
  return tpl;
}

/** Rend un template : chaque variable est validée par la regex de son placeholder. */
export function render(tpl, vars = {}) {
  checkTemplate(tpl);
  const out = tpl.replace(/\{([a-z]+)\}/g, (_, k) => {
    if (!(k in vars)) throw bad();
    return String(PLACEHOLDERS[k](vars[k]));
  });
  if (FORBIDDEN.test(out)) throw bad();
  return out;
}

/** `Gi1/0/12` → `1/0/12` (Omada : « interface gigabitEthernet 1/0/12 »). */
export const ifnumOf = (iface) => iface.replace(/^[A-Za-z]+/, '');

// ── Nommage d'interface ─────────────────────────────────────────────────────────────────
const LONG = [[/^gigabitethernet/, 'gi'], [/^tengigabitethernet/, 'te'], [/^twentyfivegige/, 'twe'], [/^fortygigabitethernet/, 'fo'], [/^fastethernet/, 'fa'], [/^twogigabitethernet/, 'tw'], [/^ethernet/, 'eth']];
/** Forme canonique (minuscule, préfixe court) pour rapprocher SNMP / CLI / layout. */
export function shortName(n) {
  let s = String(n ?? '').trim().toLowerCase().replace(/\s+/g, '');
  for (const [re, rep] of LONG) if (re.test(s)) { s = s.replace(re, rep); break; }
  return s;
}

// ── Layout ──────────────────────────────────────────────────────────────────────────────
/** Aplatit le layout en liste de ports { name, group, role, media, poe, row, index }. */
export function expandLayout(layout) {
  const ports = [];
  for (const g of layout?.groups ?? []) {
    const names = g.ports?.list ?? (() => {
      const { prefix, from, to, suffix = '' } = g.ports ?? {};
      return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => `${prefix}${from + i}${suffix}`);
    })();
    names.forEach((name, i) => ports.push({
      name, group: g.id, role: g.role, media: g.media, row: g.rows === 2 ? ((i % 2) === 0 ? 1 : 2) : 1,
      poe: g.ports?.poe === true, l2: g.role !== 'wan-routed', index: ports.length + 1,
    }));
  }
  return ports;
}

/** Valide et normalise un profil. Lève NetError('invalid_model', [messages-codes]). */
export function validateModel(m, { allowBuiltin = false } = {}) {
  const errs = [];
  const e = (c) => errs.push(c);
  if (!m || typeof m !== 'object') throw bad('invalid_model', ['body']);
  if (typeof m.modelId !== 'string' || !MODEL_ID.test(m.modelId)) e('modelId');
  for (const k of ['vendor', 'modelName']) if (typeof m[k] !== 'string' || !m[k].trim() || m[k].length > 80) e(k);
  if (!DEVICE_TYPES.includes(m.deviceType)) e('deviceType');
  if (!OS_FAMILIES.includes(m.osFamily)) e('osFamily');
  const cap = m.capabilities ?? {};
  for (const k of CAPS) if (typeof cap[k] !== 'boolean') e(`capabilities.${k}`);
  if (!Number.isFinite(cap.poeBudgetWatts) || cap.poeBudgetWatts < 0 || cap.poeBudgetWatts > 10000) e('capabilities.poeBudgetWatts');
  if (cap.supportsPoe === false && cap.poeBudgetWatts > 0) e('capabilities.poeBudgetWatts');
  if (m.deviceType === 'router' && cap.supportsRoutingTable !== true) e('capabilities.supportsRoutingTable');
  if (m.osFamily === 'snmp-generic' && (cap.supportsSshCli || cap.supportsTelnet)) e('capabilities.cli');
  if (m.osFamily !== 'snmp-generic' && !cap.supportsSnmp && !cap.supportsSshCli && !cap.supportsTelnet) e('capabilities.none');

  const groups = m.layout?.groups;
  if (!Array.isArray(groups) || groups.length > 16) e('layout.groups');
  else {
    const ids = new Set(); const seen = new Set();
    for (const g of groups) {
      if (typeof g?.id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(g.id) || ids.has(g.id)) e('layout.group.id'); else ids.add(g.id);
      if (typeof g?.label !== 'string' || g.label.length > 60) e('layout.group.label');
      if (!PORT_ROLES.includes(g?.role)) e('layout.group.role');
      if (!MEDIA.includes(g?.media)) e('layout.group.media');
      if (g?.rows !== undefined && g.rows !== 1 && g.rows !== 2) e('layout.group.rows');
      const p = g?.ports;
      if (p?.list) {
        if (!Array.isArray(p.list) || p.list.length > 128 || !p.list.every((n) => typeof n === 'string' && IFACE.test(n))) e('layout.group.ports');
      } else if (!p || typeof p.prefix !== 'string' || !/^[A-Za-z]{2,6}[0-9/]*$/.test(p.prefix) || !Number.isInteger(p.from) || !Number.isInteger(p.to) || p.from < 0 || p.to < p.from || p.to - p.from > 127 || (p.suffix !== undefined && !/^[0-9/]{0,8}$/.test(p.suffix))) e('layout.group.ports');
      if (p && p.poe !== undefined && typeof p.poe !== 'boolean') e('layout.group.poe');
      if (p?.poe === true && cap.supportsPoe !== true) e('layout.poeWithoutSupport');
    }
    if (!errs.length) {
      for (const p of expandLayout({ groups })) {
        if (!IFACE.test(p.name)) e('layout.port.name');
        const k = shortName(p.name); if (seen.has(k)) e('layout.port.duplicate'); seen.add(k);
      }
      if (seen.size > 256) e('layout.size');
    }
  }
  // Surcharges de commandes : chaque template est validé (placeholders en liste blanche, aucun caractère de contrôle).
  const commands = m.commands ?? {};
  if (typeof commands !== 'object' || Array.isArray(commands)) e('commands');
  else for (const [k, v] of Object.entries(commands)) {
    if (!ACTIONS.includes(k)) { e(`commands.${k}`); continue; }
    try { checkTemplate(v); } catch { e(`commands.${k}`); }
  }
  // OID SNMP : numériques uniquement.
  const oids = m.snmp?.oids ?? {};
  if (typeof oids !== 'object' || Array.isArray(oids)) e('snmp.oids');
  else for (const [k, v] of Object.entries(oids)) if (!/^[a-zA-Z0-9]{1,32}$/.test(k) || typeof v !== 'string' || !/^\d+(\.\d+)+$/.test(v)) e(`snmp.oids.${k}`);

  if (m.builtin === true && !allowBuiltin) e('builtin');
  if (errs.length) throw bad('invalid_model', [...new Set(errs)].slice(0, 20));
  return {
    modelId: m.modelId, builtin: m.builtin === true, vendor: m.vendor.trim(), modelName: m.modelName.trim(), deviceType: m.deviceType, osFamily: m.osFamily,
    capabilities: Object.fromEntries([...CAPS.map((k) => [k, cap[k]]), ['poeBudgetWatts', cap.poeBudgetWatts]]),
    layout: { groups: groups.map((g) => ({ id: g.id, label: g.label, role: g.role, media: g.media, ...(g.rows ? { rows: g.rows } : {}), ports: g.ports.list ? { list: g.ports.list, poe: g.ports.poe === true } : { prefix: g.ports.prefix, from: g.ports.from, to: g.ports.to, ...(g.ports.suffix ? { suffix: g.ports.suffix } : {}), poe: g.ports.poe === true } })) },
    snmp: { oids }, commands,
  };
}

// ── Configuration d'instance ────────────────────────────────────────────────────────────
/** Normalise la configuration (secrets déjà déchiffrés) en une structure sûre. */
export function normConfig(cfg = {}) {
  const host = typeof cfg.host === 'string' ? cfg.host.trim() : '';
  if (!HOST.test(host) && !IPV6.test(host)) throw bad('invalid_target');
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v !== null && v !== undefined ? Math.round(Math.min(Math.max(n, lo), hi)) : d; };
  const protocolPriority = cfg.protocolPriority === undefined || cfg.protocolPriority === '' ? 'ssh+snmp' : cfg.protocolPriority;
  if (!PROTOCOL_PRIORITIES.includes(protocolPriority)) throw bad('invalid_target');
  const username = typeof cfg.username === 'string' ? cfg.username : '';
  if (username && !USER.test(username)) throw bad('invalid_target');
  const secret = (v) => (typeof v === 'string' && v && !/[\0\r\n]/.test(v) ? v : undefined);
  const snmpVersion = cfg.snmpVersion === 'v3' ? 'v3' : 'v2c';
  const out = {
    host, modelId: typeof cfg.modelId === 'string' ? cfg.modelId : '', protocolPriority,
    sshPort: num(cfg.sshPort, 22, 1, 65535), telnetPort: num(cfg.telnetPort, 23, 1, 65535), snmpPort: num(cfg.snmpPort, 161, 1, 65535),
    username, password: secret(cfg.password), enablePassword: secret(cfg.enablePassword),
    hostKeySha256: typeof cfg.sshHostKeySha256 === 'string' && cfg.sshHostKeySha256.trim() ? cfg.sshHostKeySha256.trim() : undefined,
    snmpVersion, snmpCommunity: secret(cfg.snmpCommunity) ?? (snmpVersion === 'v2c' ? 'public' : undefined),
    snmpV3: snmpVersion === 'v3' ? { user: String(cfg.snmpV3User ?? ''), level: ['noAuthNoPriv', 'authNoPriv', 'authPriv'].includes(cfg.snmpV3Level) ? cfg.snmpV3Level : 'authPriv', authKey: secret(cfg.snmpV3AuthKey), privKey: secret(cfg.snmpV3PrivKey) } : undefined,
    pollSec: num(cfg.pollingIntervalSec, 30, 10, 3600),
  };
  out.useCliSsh = protocolPriority === 'ssh+snmp';
  out.useCliTelnet = protocolPriority === 'telnet+snmp';
  out.useSnmp = true;
  return out;
}
