// Fabricant d'après l'adresse MAC. Ordre de résolution : surcharges homelab → base mise à jour depuis l'interface (MongoDB) → base embarquée
// (oui-data.json, registres IEEE MA-L/MA-M/MA-S générés par scripts-private/update-oui.mjs). Un préfixe inconnu donne `vendor: null`, jamais une hypothèse.
import { readFileSync } from 'node:fs';
import { parseIeeeCsv, REGISTRIES } from './oui-parse.js';

const HOMELAB = `
000c29 VMware|005056 VMware|000569 VMware|bc2411 Proxmox (VM)|525400 QEMU/KVM|080027 VirtualBox|00155d Microsoft Hyper-V
`;
const OVERRIDES = new Map(HOMELAB.split('|').map((s) => s.trim().split(/\s+/)).filter((a) => a.length >= 2 && /^[0-9a-f]{6}$/.test(a[0])).map(([k, ...v]) => [k, v.join(' ')]));

const EMPTY = () => ({ l: {}, m: {}, s: {} });
let bundled = null;
let updated = null; // { l, m, s, updatedAt: Date, entries }
const bundledTable = () => {
  if (bundled) return bundled;
  try { bundled = JSON.parse(readFileSync(new URL('./oui-data.json', import.meta.url), 'utf8')); } catch { bundled = EMPTY(); }
  return bundled;
};
const size = (t) => Object.keys(t.l ?? {}).length + Object.keys(t.m ?? {}).length + Object.keys(t.s ?? {}).length;

export const normalizeMac = (mac) => {
  const h = String(mac ?? '').toLowerCase().replace(/[^0-9a-f]/g, '');
  return h.length === 12 ? h.match(/../g).join(':') : null;
};

function find(hex) {
  const over = OVERRIDES.get(hex.slice(0, 6));
  if (over) return over;
  for (const t of [updated, bundledTable()]) {
    if (!t) continue;
    const v = t.s?.[hex.slice(0, 9)] ?? t.m?.[hex.slice(0, 7)] ?? t.l?.[hex.slice(0, 6)];
    if (v) return v;
  }
  return null;
}

/** → { vendor: string|null, randomized: boolean } ; `randomized` = bit « administré localement » (MAC privée / VM). */
export function lookupVendor(mac) {
  const m = normalizeMac(mac);
  if (!m) return { vendor: null, randomized: false };
  const hex = m.replaceAll(':', '');
  return { vendor: find(hex), randomized: (parseInt(hex.slice(1, 2), 16) & 2) === 2 };
}

/** Table mise à jour (depuis MongoDB ou après téléchargement) ; `null` = retour à la base embarquée. */
export function setUpdatedTable(t) {
  updated = t && size(t) ? { l: t.l ?? {}, m: t.m ?? {}, s: t.s ?? {}, updatedAt: t.updatedAt ? new Date(t.updatedAt) : null, entries: size(t) } : null;
}
export function ouiInfo() {
  return updated
    ? { source: 'updated', updatedAt: updated.updatedAt ? updated.updatedAt.toISOString() : null, entries: updated.entries }
    : { source: 'bundled', updatedAt: null, entries: size(bundledTable()) };
}

const MIN_ENTRIES = 20_000; // le registre MA-L compte ~40 000 entrées : en dessous, la réponse est tronquée ou n'est pas le registre
const TABLE_ID = 'table';
const dbCol = (ctx) => { try { return ctx.db?.collection('oui') ?? null; } catch { return null; } };

/** Recharge la table mise à jour persistée (démarrage / premier accès). Best-effort. */
let loaded = false;
export async function loadPersisted(ctx) {
  if (loaded) return;
  loaded = true;
  try {
    const doc = await dbCol(ctx)?.findOne({ _id: TABLE_ID });
    if (doc?.data) setUpdatedTable({ ...doc.data, updatedAt: doc.updatedAt });
  } catch { loaded = false; }
}

/** Télécharge les registres IEEE (URL fixes, via le connecteur REST), valide puis persiste et applique à chaud. Lève un code générique. */
export async function updateFromIeee(ctx) {
  const data = EMPTY();
  for (const [kind, reg] of Object.entries(REGISTRIES)) {
    let r;
    try { r = await ctx.connectors.rest.request({ url: reg.url, method: 'GET', responseType: 'text', timeoutMs: 60_000, maxBytes: 16 * 1024 * 1024 }); }
    catch (e) { throw Object.assign(new Error('update_failed'), { code: e?.code === 'TIMEOUT' ? 'TIMEOUT' : 'UNREACHABLE' }); }
    if (!r.ok || typeof r.body !== 'string') throw Object.assign(new Error('update_failed'), { code: 'UNREACHABLE' });
    data[kind] = parseIeeeCsv(r.body, kind);
  }
  if (Object.keys(data.l).length < MIN_ENTRIES) throw Object.assign(new Error('update_failed'), { code: 'INVALID_DATA' });
  const updatedAt = new Date();
  await dbCol(ctx)?.replaceOne({ _id: TABLE_ID }, { _id: TABLE_ID, updatedAt, data }, { upsert: true }).catch(() => {});
  setUpdatedTable({ ...data, updatedAt });
  loaded = true;
  return ouiInfo();
}
