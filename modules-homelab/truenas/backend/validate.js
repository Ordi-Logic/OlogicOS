// Validation des entrées avant tout appel TrueNAS : aucune commande libre, listes blanches et regex strictes.
const invalid = () => Object.assign(new Error('invalid_input'), { code: 'invalid_input' });

/** Services pilotables (démarrer / arrêter / redémarrer / auto-démarrage). Les autres sont en lecture seule. */
export const CONTROLLED_SERVICES = ['cifs', 'nfs', 'iscsitarget', 'ssh', 'smartd'];
export const SERVICE_ACTIONS = ['start', 'stop', 'restart'];

const DATASET = /^[A-Za-z0-9_.:-]+(\/[A-Za-z0-9_.: -]+)*$/;
const SNAP_NAME = /^[A-Za-z0-9_.:-]{1,200}$/;
const UUID = /^[0-9a-fA-F-]{8,64}$/;

export function dataset(v) {
  if (typeof v !== 'string') throw invalid();
  const s = v.trim();
  if (!s || s.length > 255 || s.includes('..') || !DATASET.test(s)) throw invalid();
  return s;
}
export function snapshotName(v) {
  if (typeof v !== 'string' || !SNAP_NAME.test(v.trim())) throw invalid();
  return v.trim();
}
/** `pool/dataset@nom` → { dataset, name, id }. */
export function snapshotId(v) {
  if (typeof v !== 'string') throw invalid();
  const at = v.indexOf('@');
  if (at < 1 || v.indexOf('@', at + 1) !== -1) throw invalid();
  const ds = dataset(v.slice(0, at)); const name = snapshotName(v.slice(at + 1));
  return { dataset: ds, name, id: `${ds}@${name}` };
}
export function service(v) {
  if (typeof v !== 'string' || !CONTROLLED_SERVICES.includes(v)) throw invalid();
  return v;
}
export function serviceAction(v) {
  if (!SERVICE_ACTIONS.includes(v)) throw invalid();
  return v;
}
export function intId(v) {
  const n = typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || n < 0) throw invalid();
  return n;
}
export function alertId(v) {
  if (typeof v !== 'string' || !UUID.test(v)) throw invalid();
  return v;
}
export function scrubAction(v) {
  if (v !== 'start' && v !== 'stop') throw invalid();
  return v;
}
/** MCP : couper ou redémarrer SSH peut verrouiller l'accès à la machine ; refusé hors UI (confirmation humaine). */
export function mcpServiceAllowed(name, action) {
  if (name === 'ssh' && action !== 'start') throw Object.assign(new Error('forbidden_service'), { code: 'forbidden_service' });
}
