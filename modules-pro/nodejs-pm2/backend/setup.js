// Préparation automatique de la machine choisie (Node/PM2 en natif, conteneur en mode Docker) : une seule tentative par
// configuration de machine. Un échec n'est pas relancé seul (bouton « Réessayer »). Un changement de machine ou de
// conteneur relance la préparation.
import { normConfig } from './validate.js';
import { detect, install } from './provision.js';
import { startOperation, listOperations } from './ops.js';

const cache = new Map(); // instanceId -> { sig, status, code } (repli si la base est indisponible)
const pending = new Map(); // instanceId -> promesse : le job et l'interface ne lancent pas deux installations

export const forgetSetup = (instanceId) => cache.delete(instanceId);

export const signatureOf = (cfg) => JSON.stringify([cfg.hostKind, cfg.hostRef, cfg.runtime, cfg.nodeVersion, cfg.baseDir,
  ...(cfg.runtime === 'docker' ? [cfg.containerName, cfg.networkMode, cfg.publishedPorts] : [])]);

const col = (ctx, instanceId) => ctx.db.forInstance(instanceId).collection('setup');
async function load(ctx, instanceId) {
  if (cache.has(instanceId)) return cache.get(instanceId);
  try { return (await col(ctx, instanceId).find({}).toArray())[0] ?? null; } catch { return null; }
}
async function save(ctx, instanceId, state) {
  cache.set(instanceId, state);
  try { const c = col(ctx, instanceId); await c.deleteOne({ key: 'host' }); await c.insertOne({ key: 'host', ...state }); } catch { /* cache seul */ }
}

const runningInstall = (instanceId) => listOperations(instanceId).find((o) => o.kind === 'install' && o.status === 'running');

/** Lance l'installation et mémorise son issue. */
export async function startInstall(ctx, instance, by = null) {
  const sig = signatureOf(normConfig(instance.config));
  const op = startOperation(ctx, instance, { kind: 'install', by }, (io) => install(ctx, instance, io));
  await save(ctx, instance.id, { sig, status: 'installing', code: null });
  op.done.then((r) => save(ctx, instance.id, { sig, status: r.ok ? 'ready' : 'failed', code: r.ok ? null : r.code }));
  return op;
}

async function ensure(ctx, instance, { by, retry }) {
  const running = runningInstall(instance.id);
  if (running) return { status: 'installing', operationId: running.id };
  const sig = signatureOf(normConfig(instance.config));
  const state = await load(ctx, instance.id);
  if (!retry && state?.sig === sig) {
    if (state.status === 'ready') return { status: 'ready' };
    if (state.status === 'failed') return { status: 'failed', code: state.code };
    // « installing » sans opération en cours : le serveur a redémarré, on reprend.
  }
  const changed = !!state && state.sig !== sig; // le conteneur existant ne reflète plus la configuration
  let found;
  try { found = await detect(ctx, instance); } catch (e) { return { status: 'unreachable', code: e.code ?? 'CONNECT' }; }
  if (found.ready && !changed) { await save(ctx, instance.id, { sig, status: 'ready', code: null }); return { status: 'ready' }; }
  return { status: 'installing', operationId: (await startInstall(ctx, instance, by)).id };
}

/** → { status: 'ready'|'installing'|'failed'|'unreachable', operationId?, code? } */
export function ensureHost(ctx, instance, { by = null, retry = false } = {}) {
  if (!pending.has(instance.id)) pending.set(instance.id, ensure(ctx, instance, { by, retry }).finally(() => pending.delete(instance.id)));
  return pending.get(instance.id);
}
