// Secrets, configs et réseaux overlay du Swarm. Les valeurs de secrets ne sont jamais relues ni journalisées.
import { DmError } from './validate.js';
import { manager } from './swarm.js';
import { labels, ref, swarmName } from './swarm-validate.js';

const MAX_DATA = 500 * 1024; // limite Docker : 500 Ko

const brief = (o) => ({ id: o.ID, name: o.Spec?.Name, labels: o.Spec?.Labels ?? {}, createdAt: o.CreatedAt ?? null, updatedAt: o.UpdatedAt ?? null });

export async function listSecrets(ctx, inst) { const { docker } = await manager(ctx, inst); return (await docker.listSecrets()).map(brief); }
export async function listConfigs(ctx, inst) { const { docker } = await manager(ctx, inst); return (await docker.listConfigs()).map(brief); }

function data(value) {
  if (typeof value !== 'string' || !value.length || Buffer.byteLength(value) > MAX_DATA || value.includes('\0')) throw new DmError('invalid_input');
  return Buffer.from(value, 'utf8').toString('base64');
}

export async function createSecret(ctx, inst, { name, value, labels: lab } = {}) {
  const { docker } = await manager(ctx, inst);
  const nm = swarmName(name);
  if ((await docker.listSecrets()).some((s) => s.Spec?.Name === nm)) throw new DmError('CONFLICT');
  const r = await docker.createSecret({ Name: nm, Data: data(value), Labels: labels(lab ?? {}) });
  return { ok: true, id: r.id, name: nm };
}

export async function createConfig(ctx, inst, { name, value, labels: lab } = {}) {
  const { docker } = await manager(ctx, inst);
  const nm = swarmName(name);
  if ((await docker.listConfigs()).some((s) => s.Spec?.Name === nm)) throw new DmError('CONFLICT');
  const r = await docker.createConfig({ Name: nm, Data: data(value), Labels: labels(lab ?? {}) });
  return { ok: true, id: r.id, name: nm };
}

async function removeNamed(ctx, inst, kind, id, confirm) {
  ref(id);
  const { docker } = await manager(ctx, inst);
  const list = await (kind === 'secret' ? docker.listSecrets() : docker.listConfigs());
  const cur = list.find((x) => x.ID === id || x.Spec?.Name === id);
  if (!cur) throw new DmError('NOT_FOUND');
  if (confirm !== cur.Spec.Name) throw new DmError('confirmation_required');
  await (kind === 'secret' ? docker.removeSecret(cur.ID) : docker.removeConfig(cur.ID));
  return { ok: true, name: cur.Spec.Name };
}
export const removeSecret = (ctx, inst, id, { confirm } = {}) => removeNamed(ctx, inst, 'secret', id, confirm);
export const removeConfig = (ctx, inst, id, { confirm } = {}) => removeNamed(ctx, inst, 'config', id, confirm);

// ── Réseaux overlay ──────────────────────────────────────────────────────────────────────
export async function listOverlayNetworks(ctx, inst) {
  const { docker } = await manager(ctx, inst);
  return (await docker.listNetworks()).filter((n) => n.Scope === 'swarm' || n.Driver === 'overlay').map((n) => ({
    id: n.Id, name: n.Name, driver: n.Driver, scope: n.Scope, attachable: n.Attachable === true, internal: n.Internal === true, ingress: n.Ingress === true,
    encrypted: n.Options?.encrypted !== undefined, subnets: (n.IPAM?.Config ?? []).map((c) => c.Subnet).filter(Boolean), stack: n.Labels?.['com.docker.stack.namespace'] ?? null,
  }));
}

export async function createOverlayNetwork(ctx, inst, { name, attachable = false, internal = false, encrypted = false, labels: lab } = {}) {
  const { docker } = await manager(ctx, inst);
  const nm = swarmName(name);
  if ((await docker.listNetworks()).some((n) => n.Name === nm)) throw new DmError('CONFLICT');
  const r = await docker.createNetwork({ Name: nm, Driver: 'overlay', Attachable: attachable === true, Internal: internal === true, Labels: labels(lab ?? {}), ...(encrypted === true ? { Options: { encrypted: 'true' } } : {}) });
  return { ok: true, id: r.id, name: nm };
}

export async function removeOverlayNetwork(ctx, inst, id, { confirm } = {}) {
  ref(id);
  const { docker } = await manager(ctx, inst);
  const cur = (await docker.listNetworks()).find((n) => n.Id === id || n.Name === id);
  if (!cur || !(cur.Scope === 'swarm' || cur.Driver === 'overlay')) throw new DmError('NOT_FOUND');
  if (cur.Ingress) throw new DmError('invalid_input');
  if (confirm !== cur.Name) throw new DmError('confirmation_required');
  await docker.removeNetwork(cur.Id);
  return { ok: true, name: cur.Name };
}
