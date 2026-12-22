// Assistant « former un swarm » : initialise le swarm sur une instance (si besoin) puis fait rejoindre d'autres instances
// docker-manager. Les jetons de join sont lus et transmis côté serveur uniquement (jamais renvoyés, journalisés ni audités).
import { DmError } from './validate.js';
import { clientOf, refresh } from './actions.js';
import { audit } from './state.js';
import { init, summarize } from './swarm.js';
import { addr, enumOf, NODE_ROLES, SWARM_PORT } from './swarm-validate.js';

const MAX_JOIN = 20;

/** Adresse de joignabilité d'une instance (hôte configuré), sauf surcharge validée. */
const hostOf = (inst, override) => addr(override ?? inst.config?.host, { defaultPort: SWARM_PORT });

/**
 * @param managerInst  instance qui devient (ou est déjà) manager
 * @param joins        [{ inst, role, advertiseAddr? }]
 * @param opts         { advertiseAddr?, autolock? }
 * @returns { clusterId, managerAddr, results:[{ instanceId, name, role, status, code? }] } — status: initialized|joined|already_member|other_swarm|failed
 */
export async function formSwarm(ctx, managerInst, joins, { advertiseAddr, autolock = false, userId } = {}) {
  if (!Array.isArray(joins) || joins.length > MAX_JOIN) throw new DmError('invalid_input');
  const seen = new Set([managerInst.id]);
  for (const j of joins) { if (seen.has(j.inst.id)) throw new DmError('invalid_input'); seen.add(j.inst.id); enumOf(j.role ?? 'worker', NODE_ROLES); }

  const mdocker = clientOf(ctx, managerInst.config);
  let sw = summarize(await mdocker.info());
  const results = [];
  if (sw.active && !sw.isManager) throw new DmError('NOT_SWARM_MANAGER');
  if (!sw.active) {
    await init(ctx, managerInst, { advertiseAddr: advertiseAddr ?? hostOf(managerInst).text, autolock });
    await audit(ctx, managerInst, 'swarm.init', 'cluster', 'ok', userId);
    sw = summarize(await mdocker.info());
    results.push({ instanceId: managerInst.id, name: managerInst.name, role: 'manager', status: 'initialized' });
  }
  const managerAddr = addr(sw.nodeAddr ? `${sw.nodeAddr}` : hostOf(managerInst).text, { defaultPort: SWARM_PORT }).text;
  const tokens = (await mdocker.swarmInspect()).JoinTokens ?? {};

  for (const j of joins) {
    const role = j.role ?? 'worker';
    const base = { instanceId: j.inst.id, name: j.inst.name, role };
    try {
      const d = clientOf(ctx, j.inst.config);
      const cur = summarize(await d.info());
      if (cur.active) { results.push({ ...base, status: cur.clusterId === sw.clusterId ? 'already_member' : 'other_swarm' }); continue; }
      const token = role === 'manager' ? tokens.Manager : tokens.Worker;
      if (!token) throw new DmError('NOT_SWARM_MANAGER');
      const adv = hostOf(j.inst, j.advertiseAddr);
      await d.swarmJoin({ ListenAddr: `0.0.0.0:${SWARM_PORT}`, AdvertiseAddr: adv.text, RemoteAddrs: [managerAddr], JoinToken: token });
      await audit(ctx, j.inst, 'swarm.join', managerInst.name.slice(0, 64), 'ok', userId);
      await refresh(ctx, j.inst);
      results.push({ ...base, status: 'joined' });
    } catch (e) {
      await audit(ctx, j.inst, 'swarm.join', managerInst.name.slice(0, 64), e.code ?? 'error', userId);
      results.push({ ...base, status: 'failed', code: e.code ?? 'error' }); // code générique : jamais le message brut
    }
  }
  await refresh(ctx, managerInst);
  return { ok: results.every((r) => r.status !== 'failed' && r.status !== 'other_swarm'), clusterId: sw.clusterId, managerAddr, results };
}
