// Mises à jour du firmware OPNsense (API core/firmware/*), partagées entre routes HTTP, outils MCP et collecte.
// Seule la mise à jour mineure (`core/firmware/update`) est pilotable : la montée de version majeure
// (`core/firmware/upgrade`) est signalée mais jamais lancée d'ici, elle se fait depuis l'interface OPNsense.
import { OpnError } from './client.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const text = (v, max = 255) => (v === undefined || v === null || v === '' ? null : String(v).slice(0, max));
const REASON = { new_packages: 'new', reinstall_packages: 'reinstall', upgrade_packages: 'upgrade', downgrade_packages: 'downgrade', remove_packages: 'remove' };

function packagesOf(raw) {
  // `all_packages` est calculé par OPNsense (objet indexé par nom) ; repli sur les listes brutes du check.
  const all = raw?.all_packages && typeof raw.all_packages === 'object' ? Object.values(raw.all_packages) : [];
  const list = all.length
    ? all.map((p) => ({ name: p.name, current: p.old, next: p.new, reason: p.reason }))
    : Object.entries(REASON).flatMap(([key, reason]) => arr(raw?.[key]).map((p) => ({ name: p.name, current: p.current_version ?? p.version, next: p.new_version ?? p.version, reason })));
  return list.filter((p) => p?.name).slice(0, 500).map((p) => ({ name: text(p.name), current: text(p.current), next: text(p.next), reason: text(p.reason, 32) }));
}

/**
 * Pure : réponse de `core/firmware/status` -> état normalisé.
 * `state` : unknown (aucune vérification faite), up_to_date, updates (mineures installables), major_only, error.
 */
export function normFirmware(raw) {
  const f = raw ?? {};
  const version = text(f.product?.product_version ?? f.product_version);
  const packages = packagesOf(f);
  const legacy = Number(f.updates) || 0; // anciennes versions : compteur explicite
  const updates = f.status === 'upgrade' ? 0 : packages.length || legacy;
  const checked = !!(f.product?.product_check || f.last_check || f.all_packages || f.updates !== undefined);
  const state = f.status === 'error' ? 'error' : f.status === 'upgrade' ? 'major_only' : updates > 0 ? 'updates' : checked ? 'up_to_date' : 'unknown';
  const major = text(f.upgrade_major_version);
  return {
    state, status: f.status ?? null, version, updates, packages: f.status === 'upgrade' ? [] : packages,
    needsReboot: String(f.needs_reboot ?? '0') === '1',
    lastCheck: text(f.last_check),
    majorVersion: major && major !== version ? major : null,
    message: text(f.status_msg, 500),
  };
}

/** Si l'état lu diffère de celui du snapshot, la prochaine collecte relit le firmware sans attendre le cycle lent. */
export function syncSnapshot(st, f) {
  const known = st.snapshot?.system?.firmware;
  if (!known || known.state !== f.state || known.updates !== f.updates) st.slow = null;
  return f;
}

export const getStatus = async (api) => normFirmware(await api.get('core/firmware/status'));

const isBusy = async (api) => String((await api.get('core/firmware/running'))?.status) === 'busy';

/** État de l'opération firmware en cours ou de la dernière. `log` : fin du journal OPNsense (réservé admin/operator). */
export async function getProgress(api, { withLog = false } = {}) {
  const [busy, r] = await Promise.all([isBusy(api), api.get('core/firmware/upgradestatus')]);
  const status = ['running', 'done', 'reboot', 'error'].includes(r?.status) ? r.status : 'error';
  return { busy, status, ...(withLog ? { log: String(r?.log ?? '').split('\n').slice(-60).join('\n').slice(-8000) } : {}) };
}

function accepted(r) {
  if (r?.status !== 'ok') throw new OpnError('REFUSED');
}

/** Lance la recherche de mises à jour (asynchrone côté OPNsense). */
export async function startCheck(api) {
  if (await isBusy(api)) throw new OpnError('BUSY');
  accepted(await api.post('core/firmware/check'));
  return { started: true };
}

/** Lance l'installation des mises à jour mineures. L'état est relu sur le pare-feu juste avant de lancer. */
export async function startUpdate(api) {
  if (await isBusy(api)) throw new OpnError('BUSY');
  const f = await getStatus(api);
  if (f.state === 'major_only') throw new OpnError('MAJOR_ONLY');
  if (f.state === 'unknown') throw new OpnError('CHECK_REQUIRED');
  if (f.state === 'error') throw new OpnError('CHECK_FAILED');
  if (f.state !== 'updates') throw new OpnError('NO_UPDATES');
  accepted(await api.post('core/firmware/update'));
  return { started: true, version: f.version, updates: f.updates, needsReboot: f.needsReboot, packages: f.packages };
}
