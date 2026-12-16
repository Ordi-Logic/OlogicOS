// Cibles réseau d'une instance, pour borner le Blind-Use (`accessControl.allowedTargets`). Pur, sans DNS.
import { BlockList, isIP } from 'node:net';
import { isSecretField } from '../instances/validate.js';
import { targetsOfUri } from '../module-loader/instances-index.js';

const HOST_KEY = /(^(host|ip|address|server|endpoint)|host|url)$/i;

function hostOf(value) {
  let v = String(value).trim().toLowerCase();
  if (!v) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(v)) { try { v = new URL(v).hostname; } catch { return v; } }
  else if (/^\[.+\](:\d+)?$/.test(v)) v = v.slice(1, v.indexOf(']'));
  else if (/^[^:]+:\d+$/.test(v)) v = v.slice(0, v.indexOf(':'));
  return v.replace(/^\[|\]$/g, '');
}

/** Tous les hôtes vers lesquels la configuration (résolue) d'une instance peut envoyer ses identifiants. */
export function hostsOf(manifest, config) {
  const out = new Set();
  for (const f of manifest.instanceConfig.schema) {
    const v = config[f.key] ?? f.default;
    if (typeof v !== 'string' || !v) continue;
    if (f.key === manifest.targetUriKey) { for (const t of targetsOfUri(v)) out.add(t.host); continue; }
    if (isSecretField(f) || !(f.type === 'url' || f.key === manifest.targetKey || HOST_KEY.test(f.key))) continue;
    const h = hostOf(v);
    if (h) out.add(h);
  }
  return [...out];
}

const CIDR = /^([0-9a-f.:]+)\/(\d{1,3})$/i;

/** Une règle d'`allowedTargets` est-elle bien formée (nom d'hôte, IP ou CIDR) ? */
export function isTargetRule(rule) {
  const m = CIDR.exec(rule);
  if (m) { const fam = isIP(m[1]); return fam !== 0 && Number(m[2]) <= (fam === 4 ? 32 : 128); }
  return isIP(rule) !== 0 || /^[a-z0-9]([a-z0-9._-]{0,252})$/i.test(rule);
}

/** Vrai si la liste d'hôtes est non vide et que CHACUN est couvert par une règle. */
export function targetsAllowed(hosts, rules = []) {
  if (!hosts.length || !rules.length) return false;
  const list = new BlockList(); const names = new Set();
  for (const r of rules) {
    const m = CIDR.exec(r);
    if (m) list.addSubnet(m[1], Number(m[2]), isIP(m[1]) === 6 ? 'ipv6' : 'ipv4');
    else if (isIP(r)) list.addAddress(r, isIP(r) === 6 ? 'ipv6' : 'ipv4');
    else names.add(r.toLowerCase());
  }
  return hosts.every((h) => { const fam = isIP(h); return fam ? list.check(h, fam === 6 ? 'ipv6' : 'ipv4') : names.has(h); });
}
