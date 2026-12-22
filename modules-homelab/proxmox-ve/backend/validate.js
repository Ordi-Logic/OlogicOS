// Validation des entrées avant tout appel Proxmox : tout ce qui part dans un chemin d'API ou un corps est contrôlé ici.
import { ProxError } from './client.js';

export const NODE = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
export const SNAPNAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
export const STORAGE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const UPID = /^UPID:[A-Za-z0-9._:@!-]{1,300}$/;
const TAG = /^[A-Za-z0-9_.-]{1,32}$/;

export const TYPES = ['qemu', 'lxc'];
export const POWER_ACTIONS = ['start', 'shutdown', 'stop', 'reboot', 'suspend', 'resume'];
export const MCP_POWER_ACTIONS = ['start', 'shutdown', 'stop', 'reboot'];
export const BACKUP_MODES = ['snapshot', 'suspend', 'stop'];
export const BACKUP_COMPRESS = ['0', 'gzip', 'lzo', 'zstd'];

const bad = () => new ProxError('invalid_input');

export function checkNode(v) { if (typeof v !== 'string' || !NODE.test(v)) throw bad(); return v; }
export function checkType(v) { if (!TYPES.includes(v)) throw bad(); return v; }
export function checkVmid(v) {
  const n = typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || n < 100 || n > 999_999_999) throw bad();
  return n;
}
export function checkSnapName(v) { if (typeof v !== 'string' || !SNAPNAME.test(v) || v === 'current') throw bad(); return v; }
export function checkStorage(v) { if (typeof v !== 'string' || !STORAGE.test(v)) throw bad(); return v; }
export function checkUpid(v) { if (typeof v !== 'string' || !UPID.test(v)) throw bad(); return v; }
export function checkPackageName(v) { if (typeof v !== 'string' || !/^[a-z0-9][a-z0-9+.-]{0,127}$/.test(v)) throw bad(); return v; }
export function checkAction(type, v) {
  if (!POWER_ACTIONS.includes(v)) throw bad();
  if (type === 'lxc' && (v === 'suspend' || v === 'resume')) throw bad(); // pas de pause pour LXC
  return v;
}

/** Chemin de base d'un invité : `nodes/<node>/<type>/<vmid>` (composants validés puis encodés). */
export function guestPath(node, type, vmid) {
  return `nodes/${encodeURIComponent(checkNode(node))}/${checkType(type)}/${checkVmid(vmid)}`;
}

/** Tags : tableau ou chaîne `a;b` → liste normalisée, séparée par `;`. */
export function normTags(v) {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[;,\s]+/) : null;
  if (!list) throw bad();
  const clean = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
  if (clean.length > 20 || clean.some((x) => !TAG.test(x))) throw bad();
  return clean.join(';');
}

const intIn = (v, min, max) => { if (!Number.isInteger(v) || v < min || v > max) throw bad(); return v; };

/** Corps de PUT /config : liste blanche stricte (aucune clé libre, pas de `delete`). */
export function buildConfig(type, input) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw bad();
  const allowed = type === 'lxc' ? ['cores', 'memory', 'swap', 'onboot', 'tags', 'description'] : ['cores', 'memory', 'onboot', 'tags', 'description'];
  const body = {};
  for (const [k, v] of Object.entries(input)) {
    if (!allowed.includes(k)) throw bad();
    switch (k) {
      case 'cores': body.cores = intIn(v, 1, 512); break;
      case 'memory': body.memory = intIn(v, 16, 4_194_304); break; // MiB
      case 'swap': body.swap = intIn(v, 0, 4_194_304); break;
      case 'onboot': if (typeof v !== 'boolean') throw bad(); body.onboot = v ? 1 : 0; break;
      case 'tags': body.tags = normTags(v); break;
      case 'description': if (typeof v !== 'string' || v.length > 2048) throw bad(); body.description = v; break;
      default: throw bad();
    }
  }
  if (!Object.keys(body).length) throw bad();
  return body;
}

export function buildVzdump({ vmid, storage, mode = 'snapshot', compress = 'zstd' }) {
  if (!BACKUP_MODES.includes(mode) || !BACKUP_COMPRESS.includes(String(compress))) throw bad();
  return { vmid: String(checkVmid(vmid)), storage: checkStorage(storage), mode, compress: String(compress) };
}

export function checkText(v, max = 255) {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || v.length > max || /[\r\n]/.test(v)) throw bad();
  return v;
}
