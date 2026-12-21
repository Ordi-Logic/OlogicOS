// Modification d'un conteneur existant. Docker ne change pas ports/env/volumes en place : le conteneur est recréé.
// Séquence : pull → arrêt → renommage de l'ancien → création → démarrage → vérification → suppression de l'ancien.
// Tout échec après l'arrêt remet l'ancien conteneur en place. Les volumes ne sont jamais supprimés.
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { DmError, MASK, containerRef, envList } from './validate.js';
import { clientOf, snapshotFor, refresh } from './actions.js';
import { FORBIDDEN_CAPS, checkMount, normContainerSpec, policyOf } from './deploy-validate.js';
import { loadStack } from './stacks-store.js';
import { portConflicts, pullIfNeeded, ensureNetwork, verifyRunning } from './deployer.js';

const LBL_PROJECT = 'com.docker.compose.project';
const LBL_MANAGED = 'ologicos.managed';
const LBL_HASH = 'ologicos.config-hash';
const BUILTIN_NETS = ['bridge', 'host', 'none'];

const nameOf = (i) => String(i.Name ?? '').replace(/^\//, '');
const modeOf = (i) => { const m = i.HostConfig?.NetworkMode || 'bridge'; return m === 'default' ? 'bridge' : m; };

/** Défauts de l'image d'origine : ce qui en provient n'est pas figé dans le nouveau conteneur (la nouvelle image apporte les siens). */
async function imageDefaults(docker, i) {
  if (!i.Image) return {};
  try { return (await docker.inspectImage(i.Image))?.Config ?? {}; } catch (e) { if (e.code === 'NOT_FOUND') return {}; throw e; }
}

const ownEnv = (i, img) => { const base = new Set(img.Env ?? []); return (i.Config?.Env ?? []).filter((e) => !base.has(e)); };

/** Publications à port hôte fixe (éditables) ; les autres (port aléatoire, plages) sont conservées telles quelles. */
function splitBindings(i) {
  const fixed = []; const other = {};
  for (const [key, list] of Object.entries(i.HostConfig?.PortBindings ?? {})) {
    const [cp, protocol = 'tcp'] = key.split('/');
    for (const b of list ?? []) {
      if (/^\d+$/.test(b.HostPort ?? '') && Number(b.HostPort) > 0 && ['tcp', 'udp'].includes(protocol)) fixed.push({ hostPort: Number(b.HostPort), containerPort: Number(cp), protocol, hostIp: b.HostIp || '' });
      else (other[key] ??= []).push(b);
    }
  }
  return { fixed: collapsePorts(fixed), other };
}

/** Docker déplie les plages (50000-50100 → 101 liaisons) : on regroupe les ports consécutifs pour les réafficher en plage. */
export function collapsePorts(list) {
  const sorted = [...list].sort((a, b) => (a.hostIp || '').localeCompare(b.hostIp || '') || a.protocol.localeCompare(b.protocol) || a.hostPort - b.hostPort);
  const out = [];
  for (const p of sorted) {
    const last = out[out.length - 1];
    if (last && last.hostIp === p.hostIp && last.protocol === p.protocol && last.endH + 1 === p.hostPort && last.endC + 1 === p.containerPort) { last.endH = p.hostPort; last.endC = p.containerPort; }
    else out.push({ ...p, endH: p.hostPort, endC: p.containerPort });
  }
  return out.map(({ endH, endC, ...p }) => (endH === p.hostPort ? p : { ...p, hostPort: `${p.hostPort}-${endH}`, containerPort: `${p.containerPort}-${endC}` }));
}

const mountsOf = (i) => (i.Mounts ?? []).filter((m) => m.Type === 'bind' || m.Type === 'volume')
  .map((m) => ({ source: m.Type === 'volume' ? m.Name : m.Source, target: m.Destination, readOnly: m.RW === false, type: m.Type }));

/** Le conteneur dispose-t-il d'un accès que la politique de déploiement refuserait ? Si oui : modification réservée aux admins. */
function isElevated(i, policy) {
  const h = i.HostConfig ?? {};
  if (h.Privileged || h.PidMode === 'host' || h.IpcMode === 'host' || h.UsernsMode === 'host' || h.UTSMode === 'host') return true;
  if (h.Devices?.length || h.DeviceRequests?.length || h.SecurityOpt?.length || h.VolumesFrom?.length) return true;
  if ((h.CapAdd ?? []).some((c) => FORBIDDEN_CAPS.has(String(c).toUpperCase().replace(/^CAP_/, '')))) return true;
  const mode = modeOf(i);
  if ((mode === 'host' && !policy.allowHostNetwork) || mode.startsWith('container:')) return true;
  return mountsOf(i).some((m) => { if (m.type !== 'bind') return false; try { checkMount(m, policy); return false; } catch { return true; } });
}

async function load(ctx, inst, id, role) {
  containerRef(id);
  const docker = clientOf(ctx, inst.config);
  const i = await docker.inspect(id);
  const labels = i.Config?.Labels ?? {};
  const project = labels[LBL_PROJECT] || null;
  const savedStack = project && labels[LBL_MANAGED] === 'true' && await loadStack(ctx, inst, project) ? project : null;
  const policy = policyOf(inst.config);
  const elevated = isElevated(i, policy);
  if (elevated && role !== 'admin') throw new DmError('edit_requires_admin');
  return { docker, i, project, savedStack, policy, elevated };
}

/** Configuration éditable d'un conteneur (formulaire). Valeurs d'environnement sensibles masquées côté serveur. */
export async function editableConfig(ctx, inst, id, { role } = {}) {
  const { docker, i, project, savedStack, elevated } = await load(ctx, inst, id, role);
  if (savedStack) return { id: i.Id, name: nameOf(i), savedStack };
  const h = i.HostConfig ?? {};
  return {
    id: i.Id, name: nameOf(i), savedStack: null, composeProject: project, elevated,
    image: i.Config?.Image ?? '',
    restartPolicy: h.RestartPolicy?.Name || 'no',
    networkMode: modeOf(i),
    ports: splitBindings(i).fixed,
    volumes: mountsOf(i).map(({ source, target, readOnly }) => ({ source, target, readOnly })),
    env: envList(ownEnv(i, await imageDefaults(docker, i))).map((e) => ({ key: e.key, value: e.value, isSecret: e.sensitive })),
    memoryLimitMb: h.Memory ? Math.round(h.Memory / 1048576) : null,
    cpuLimit: h.NanoCpus ? h.NanoCpus / 1e9 : null,
  };
}

/** Valide la demande et construit la spécification du nouveau conteneur. Aucune écriture. */
export async function planUpdate(ctx, inst, id, input, { role } = {}) {
  const { docker, i, savedStack, policy } = await load(ctx, inst, id, role);
  if (savedStack) throw new DmError('edit_in_stack');
  if (i.Id.startsWith(hostname()) && hostname().length >= 12) throw new DmError('edit_self'); // OlogicOS s'arrêterait au milieu de l'opération
  if (i.HostConfig?.AutoRemove) throw new DmError('edit_unsupported'); // supprimé par Docker dès l'arrêt : aucun retour arrière possible

  // Valeur masquée = valeur actuelle de la même variable, résolue ici et jamais renvoyée.
  const current = new Map(envList(i.Config?.Env, true).map((e) => [e.key, e.value]));
  const env = (input.env ?? []).map((e) => {
    if (e?.value !== MASK) return e;
    if (!current.has(e.key)) throw new DmError('invalid_env');
    return { ...e, value: current.get(e.key) };
  });

  // Montages et réseau inchangés : conservés tels quels. Seuls les nouveaux passent par la politique de déploiement.
  const before = mountsOf(i);
  if (input.volumes !== undefined && !Array.isArray(input.volumes)) throw new DmError('invalid_volume');
  const wantedVols = input.volumes ?? [];
  const same = (v) => before.find((m) => m.source === v.source && m.target === v.target && m.readOnly === (v.readOnly === true));
  const kept = wantedVols.map(same).filter(Boolean);
  const oldMode = modeOf(i);
  const modeChanged = !!input.networkMode && input.networkMode !== oldMode;
  const spec = normContainerSpec({ ...input, env, volumes: wantedVols.filter((v) => !same(v)), networkMode: modeChanged ? input.networkMode : undefined }, policy);
  const targets = [...kept, ...spec.volumes].map((v) => v.target);
  if (new Set(targets).size !== targets.length) throw new DmError('invalid_volume');

  const oldName = nameOf(i);
  const snap = await snapshotFor(ctx, inst, { fresh: true });
  const others = (snap?.containers ?? []).filter((c) => c.id !== i.Id);
  if (spec.name !== oldName && others.some((c) => c.name === spec.name)) throw new DmError('CONFLICT');
  const conflicts = portConflicts({ containers: others }, spec.ports);
  if (conflicts.length) throw new DmError('port_conflict', { conflicts });
  // Un conteneur qui partage la pile réseau de celui-ci le référence par ID : la recréation le casserait.
  for (const c of await docker.listContainers()) if ([`container:${i.Id}`, `container:${oldName}`].includes(c.HostConfig?.NetworkMode)) throw new DmError('edit_has_dependents');

  const img = await imageDefaults(docker, i);
  const C = i.Config ?? {}; const H = structuredClone(i.HostConfig ?? {});
  const inherited = (k) => isDeepStrictEqual(C[k] ?? null, img[k] ?? null);
  const own = (k) => (inherited(k) ? {} : { [k]: C[k] });
  const labels = Object.fromEntries(Object.entries(C.Labels ?? {}).filter(([k, v]) => k !== LBL_HASH && img.Labels?.[k] !== v));

  // Montages : on reprend la définition d'origine (options comprises) ; un volume anonyme est remonté par son nom.
  const rawBinds = H.Binds ?? []; const rawMounts = H.Mounts ?? [];
  const binds = []; const mounts = rawMounts.filter((m) => m.Type !== 'bind' && m.Type !== 'volume');
  for (const m of kept) {
    const b = rawBinds.find((s) => s.split(':')[1] === m.target);
    const r = rawMounts.find((x) => x.Target === m.target);
    if (b) binds.push(b);
    else if (r) mounts.push({ ...r, Source: m.source });
    else mounts.push({ Type: m.type, Source: m.source, Target: m.target, ReadOnly: m.readOnly });
  }
  for (const v of spec.volumes) mounts.push({ Type: v.type, Source: v.source, Target: v.target, ReadOnly: v.readOnly });
  Object.assign(H, { Binds: binds, Mounts: mounts, VolumesFrom: null });

  const bindings = splitBindings(i).other;
  for (const p of spec.ports) (bindings[`${p.containerPort}/${p.protocol}`] ??= []).push({ HostIp: p.hostIp ?? '', HostPort: String(p.hostPort) });
  H.PortBindings = bindings;
  H.RestartPolicy = spec.restartPolicy === (H.RestartPolicy?.Name || 'no') ? H.RestartPolicy : { Name: spec.restartPolicy === 'no' ? '' : spec.restartPolicy, MaximumRetryCount: 0 };
  const memory = spec.memoryLimitMb ? spec.memoryLimitMb * 1048576 : 0;
  if (Math.round((H.Memory ?? 0) / 1048576) !== (spec.memoryLimitMb ?? 0)) Object.assign(H, { Memory: memory, MemorySwap: 0, MemoryReservation: 0 });
  if ((H.NanoCpus ?? 0) / 1e9 !== (spec.cpuLimit ?? 0)) { H.NanoCpus = Math.round((spec.cpuLimit ?? 0) * 1e9); if (H.NanoCpus) Object.assign(H, { CpuQuota: 0, CpuPeriod: 0 }); }
  if (H.Links?.length) H.Links = H.Links.map((l) => { const [from, to = from] = l.split(':'); return `${from.replace(/^\//, '')}:${to.split('/').pop()}`; });

  const mode = modeChanged ? spec.networkMode : oldMode;
  H.NetworkMode = mode;
  // Réseaux : inchangés = tous rattachés de nouveau (alias, IP fixe) ; changé = le nouveau réseau seul.
  const shortId = i.Id.slice(0, 12);
  const userNets = modeChanged || BUILTIN_NETS.includes(mode) || mode.startsWith('container:') ? [] : Object.entries(i.NetworkSettings?.Networks ?? {})
    .map(([name, n]) => {
      const aliases = (n.Aliases ?? []).filter((a) => a !== shortId);
      return { name, config: { ...(aliases.length ? { Aliases: aliases } : {}), ...(n.IPAMConfig ? { IPAMConfig: n.IPAMConfig } : {}) } };
    })
    .sort((a, b) => (b.name === mode) - (a.name === mode));
  const [primary, ...extraNets] = userNets;

  const exposed = { ...(C.ExposedPorts ?? {}) };
  for (const k of Object.keys(img.ExposedPorts ?? {})) delete exposed[k];
  for (const k of Object.keys(bindings)) exposed[k] = {};
  const sharedNet = mode === 'host' || mode.startsWith('container:');
  const create = {
    name: spec.name, Image: spec.image,
    Env: spec.env.map((e) => `${e.key}=${e.value}`),
    Labels: { ...labels, ...spec.labels },
    ExposedPorts: mode.startsWith('container:') ? undefined : exposed,
    ...own('User'), ...own('WorkingDir'), ...own('Healthcheck'), ...own('StopSignal'), ...own('Entrypoint'),
    ...(inherited('Entrypoint') ? own('Cmd') : { Cmd: C.Cmd }), // un entrypoint personnalisé n'hérite pas du Cmd de l'image
    ...(C.StopTimeout !== undefined ? { StopTimeout: C.StopTimeout } : {}),
    ...(C.Hostname && C.Hostname !== shortId && !sharedNet ? { Hostname: C.Hostname } : {}),
    ...(C.Domainname ? { Domainname: C.Domainname } : {}),
    Tty: C.Tty === true, OpenStdin: C.OpenStdin === true,
    HostConfig: H,
    ...(primary ? { NetworkingConfig: { EndpointsConfig: { [primary.name]: primary.config } } } : {}),
  };
  const state = i.State ?? {};
  return { docker, oldId: i.Id, oldName, wasRunning: state.Running === true || state.Restarting === true, spec, create, extraNets, newNetwork: modeChanged && !BUILTIN_NETS.includes(mode) ? mode : null };
}

/** Exécute la modification. Lève `update_rolled_back` (ancien conteneur rétabli) ou `rollback_failed`. */
export async function updateContainer(ctx, inst, { id, role, spec: input }, rep) {
  const p = await planUpdate(ctx, inst, id, input, { role });
  const { docker, oldId, oldName } = p;
  const service = p.spec.name;
  await pullIfNeeded(docker, p.spec.image, p.spec.pullPolicy, rep, service);
  if (p.newNetwork) await ensureNetwork(docker, await docker.listNetworks().then((l) => l.map((n) => ({ name: n.Name }))), p.newNetwork, { [LBL_MANAGED]: 'true' });

  let newId = null; let renamed = false;
  try {
    if (p.wasRunning) { rep.step('stopping', { service: oldName }); await docker.stop(oldId); }
    await docker.rename(oldId, `${oldName.slice(0, 100)}-ologicos-old-${randomBytes(4).toString('hex')}`);
    renamed = true;
    rep.step('creating', { service });
    ({ id: newId } = await docker.createContainer(p.create));
    for (const n of p.extraNets) await docker.connectNetwork(n.name, newId, n.config);
    if (p.wasRunning) {
      rep.step('starting', { service });
      await docker.start(newId);
      if (!await verifyRunning(docker, newId, rep, service)) throw new DmError('not_running');
    } else rep.step('created', { service });
  } catch (e) {
    rep.step('rollback', { service: oldName });
    try {
      if (newId) await docker.remove(newId, { force: true });
      if (renamed) await docker.rename(oldId, oldName);
      if (p.wasRunning) await docker.start(oldId);
    } catch { await refresh(ctx, inst); throw new DmError('rollback_failed', { detail: e.code ?? 'error' }); }
    await refresh(ctx, inst);
    throw new DmError('update_rolled_back', { detail: e.code ?? 'error' });
  }
  // Le nouveau conteneur est en place : un échec de nettoyage ne doit pas déclencher de retour arrière.
  try { await docker.remove(oldId, { force: true }); } catch { rep.log(`cleanup: ${oldId.slice(0, 12)}`); }
  await refresh(ctx, inst);
  return { ok: true, id: newId.slice(0, 12), name: service };
}
