// Moteur de déploiement : conteneur unitaire et stack Compose via l'API Docker (ctx.connectors.docker), aucun fichier temporaire.
// La progression ne contient jamais de valeur d'environnement. Un seul déploiement à la fois par instance.
import { createHash, randomBytes } from 'node:crypto';
import { DmError, MASK } from './validate.js';
import { clientOf, snapshotFor, refresh } from './actions.js';
import { parseCompose } from './compose.js';
import { normContainerSpec, normEnvVars, normStackName, policyOf } from './deploy-validate.js';
import { loadStack, saveStack } from './stacks-store.js';
import { audit } from './state.js';
import { updateContainer } from './recreate.js';

export const PROGRESS_EVENT = 'docker-manager.deploy-progress';
const LBL = { project: 'com.docker.compose.project', service: 'com.docker.compose.service', managed: 'ologicos.managed', hash: 'ologicos.config-hash' };
const active = new Set();
/** Un déploiement ou une mise à jour est en cours sur cette instance. */
export const isDeploying = (instanceId) => active.has(instanceId);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 32);
export const newDeployId = () => randomBytes(8).toString('hex');

/** Émetteur de progression : `steps` conserve l'historique (MCP) ; `send` diffuse à l'utilisateur (Socket.io privé). */
export function makeReporter(ctx, { deployId, instanceId, userId, kind, target }) {
  const steps = []; const layers = new Map(); let lastLayerEmit = 0;
  const base = { deployId, instanceId, kind, target };
  const send = (p) => { try { if (userId && ctx.realtime?.emitToUser) ctx.realtime.emitToUser(userId, PROGRESS_EVENT, { ...base, ts: Date.now(), ...p }); } catch { /* temps réel indisponible */ } };
  return {
    steps,
    step(phase, extra = {}) { steps.push({ phase, ...extra }); if (steps.length > 200) steps.shift(); send({ phase, ...extra }); },
    layer(ev, service) {
      if (!ev.id) return;
      layers.set(ev.id, { current: ev.current ?? layers.get(ev.id)?.current ?? 0, total: ev.total ?? layers.get(ev.id)?.total ?? 0, status: ev.status });
      const now = Date.now();
      if (now - lastLayerEmit < 250 && !/complete/i.test(ev.status)) return;
      lastLayerEmit = now;
      const list = [...layers].map(([id, l]) => ({ id, status: l.status, pct: l.total ? Math.min(100, Math.round((l.current / l.total) * 100)) : (/complete|exists/i.test(l.status) ? 100 : 0) }));
      const done = list.length ? Math.round(list.reduce((a, l) => a + l.pct, 0) / list.length) : 0;
      send({ phase: 'pulling', service, layers: list.slice(-20), pct: done });
    },
    resetLayers() { layers.clear(); },
    log(line) { send({ phase: 'log', line: String(line).slice(0, 300) }); },
  };
}

export async function pullIfNeeded(docker, image, policy, rep, service) {
  if (policy === 'if-not-present') { try { await docker.inspectImage(image); rep.step('pulling', { service, skipped: true, pct: 100 }); return; } catch (e) { if (e.code !== 'NOT_FOUND') throw e; } }
  rep.resetLayers(); rep.step('pulling', { service, pct: 0 });
  await docker.pullImage(image, { onProgress: (ev) => rep.layer(ev, service) });
  rep.step('pulling', { service, pct: 100 });
}

/** Conflits de ports hôte avec l'inventaire courant (hors conteneurs `ignoreIds`). */
export function portConflicts(snapshot, wanted, ignore = () => false) {
  const used = [];
  for (const c of snapshot?.containers ?? []) {
    if (ignore(c) || !['running', 'restarting', 'paused', 'created'].includes(c.state)) continue;
    for (const p of c.ports ?? []) if (p.hostPort) used.push({ port: p.hostPort, proto: p.proto ?? 'tcp', ip: p.ip && p.ip !== '0.0.0.0' && p.ip !== '::' ? p.ip : null, by: c.name });
  }
  const out = [];
  for (const w of wanted) {
    const wip = w.hostIp && w.hostIp !== '0.0.0.0' ? w.hostIp : null;
    for (const u of used) if (u.port === w.hostPort && u.proto === w.protocol && (!u.ip || !wip || u.ip === wip)) out.push({ port: w.hostPort, protocol: w.protocol, container: u.by, service: w.service ?? null });
  }
  return out;
}

function hostConfigOf({ ports, volumes, restart, memoryBytes, cpus, networkMode, capAdd, capDrop, extraHosts }) {
  const hc = { PortBindings: {}, Binds: [], Mounts: [], RestartPolicy: parseRestart(restart) };
  for (const p of ports) (hc.PortBindings[`${p.containerPort}/${p.protocol}`] ??= []).push({ HostIp: p.hostIp ?? '', HostPort: String(p.hostPort) });
  for (const v of volumes) hc.Mounts.push({ Type: v.type, Source: v.source, Target: v.target, ReadOnly: v.readOnly === true });
  if (memoryBytes) hc.Memory = memoryBytes;
  if (cpus) hc.NanoCpus = Math.round(cpus * 1e9);
  if (networkMode) hc.NetworkMode = networkMode;
  if (capAdd?.length) hc.CapAdd = capAdd;
  if (capDrop?.length) hc.CapDrop = capDrop;
  if (extraHosts?.length) hc.ExtraHosts = extraHosts;
  return hc;
}
function parseRestart(r) { const [name, max] = String(r).split(':'); return { Name: name === 'no' ? '' : name, MaximumRetryCount: max ? Number(max) : 0 }; }
const exposedOf = (ports) => Object.fromEntries(ports.map((p) => [`${p.containerPort}/${p.protocol}`, {}]));

export async function ensureNetwork(docker, existing, name, labels) {
  if (existing.some((n) => n.name === name)) return;
  await docker.createNetwork({ Name: name, Driver: 'bridge', Labels: labels });
  existing.push({ name });
}

export async function verifyRunning(docker, id, rep, service) {
  await sleep(Number(process.env.DEPLOY_VERIFY_MS ?? 3000));
  const i = await docker.inspect(id);
  const st = i.State ?? {};
  const ok = st.Running === true && st.Restarting !== true;
  rep.step(ok ? 'running' : 'error', { service, state: st.Status ?? 'unknown', exitCode: st.ExitCode ?? null });
  return ok;
}

/** Conteneur unitaire. Retourne { ok, id, name, steps }. */
export async function deployContainer(ctx, inst, input, rep) {
  const policy = policyOf(inst.config);
  const spec = normContainerSpec(input, policy);
  const docker = clientOf(ctx, inst.config);
  const snap = await snapshotFor(ctx, inst, { fresh: true });
  if ((snap?.containers ?? []).some((c) => c.name === spec.name)) throw new DmError('CONFLICT');
  const conflicts = portConflicts(snap, spec.ports);
  if (conflicts.length) throw new DmError('port_conflict', { conflicts });
  await pullIfNeeded(docker, spec.image, spec.pullPolicy, rep, spec.name);
  rep.step('creating', { service: spec.name });
  const nets = await docker.listNetworks().then((l) => l.map((n) => ({ name: n.Name })));
  let networkMode = spec.networkMode;
  if (networkMode && !['bridge', 'host', 'none'].includes(networkMode)) await ensureNetwork(docker, nets, networkMode, { [LBL.managed]: 'true' });
  const create = {
    name: spec.name, Image: spec.image, Env: spec.env.map((e) => `${e.key}=${e.value}`), ExposedPorts: exposedOf(spec.ports),
    Labels: { ...spec.labels, [LBL.managed]: 'true' },
    HostConfig: hostConfigOf({ ports: spec.ports, volumes: spec.volumes, restart: spec.restartPolicy, memoryBytes: spec.memoryLimitMb ? spec.memoryLimitMb * 1048576 : undefined, cpus: spec.cpuLimit, networkMode }),
  };
  const { id } = await docker.createContainer(create);
  let ok = true;
  if (spec.autoStart) { rep.step('starting', { service: spec.name }); await docker.start(id); ok = await verifyRunning(docker, id, rep, spec.name); }
  else rep.step('created', { service: spec.name });
  await refresh(ctx, inst);
  return { ok, id: id.slice(0, 12), name: spec.name };
}

/** Résolution des variables : valeur fournie > secret stocké (réutilisé si omis ou masqué). */
async function resolveVars(ctx, inst, stackName, envVars) {
  const stored = await loadStack(ctx, inst, stackName, { decrypt: true });
  const merged = new Map((stored?.env ?? []).map((e) => [e.key, { ...e }]));
  for (const e of envVars) {
    const prev = merged.get(e.key);
    if (e.value === undefined || e.value === MASK) { if (!prev) continue; merged.set(e.key, { ...prev, isSecret: e.isSecret || prev.isSecret }); }
    else merged.set(e.key, { key: e.key, value: e.value, isSecret: e.isSecret });
  }
  // Retire de la base les variables absentes de l'envoi explicite (sauf secrets masqués ci-dessus)
  const keep = new Set(envVars.map((e) => e.key));
  const env = [...merged.values()].filter((e) => keep.has(e.key));
  return { env, stored };
}

export function validateStack(snapshot, composeYaml, { stackName, envVars = [], policy }) {
  const errors = []; const warnings = []; let plan = null;
  try { plan = parseCompose(composeYaml, { stackName, vars: Object.fromEntries(envVars.filter((e) => e.value !== undefined && e.value !== MASK).map((e) => [e.key, e.value])), policy }); }
  catch (e) { if (!(e instanceof DmError)) throw e; errors.push({ code: e.code, detail: e.detail ?? null }); }
  const ports = plan ? plan.services.flatMap((s) => s.ports.map((p) => ({ ...p, service: s.name }))) : [];
  if (plan) {
    const seen = new Map();
    for (const p of ports) { const k = `${p.protocol}/${p.hostPort}`; if (seen.has(k)) errors.push({ code: 'port_conflict', detail: { port: p.hostPort, service: p.service, other: seen.get(k) } }); else seen.set(k, p.service); }
    const own = (c) => c.stack === plan.project;
    for (const c of portConflicts(snapshot, ports, own)) warnings.push({ code: 'port_in_use', detail: c });
    for (const n of plan.networks.filter((x) => x.external)) if (!(snapshot?.networks ?? []).some((x) => x.name === n.name)) errors.push({ code: 'network_missing', detail: { network: n.name } });
  }
  return { ok: errors.length === 0, errors, warnings, services: plan?.services.map((s) => ({ name: s.name, image: s.image })) ?? [], ports: ports.map(({ service, hostPort, containerPort, protocol }) => ({ service, hostPort, containerPort, protocol })), plan };
}

/** Stack Compose (création ou mise à jour). Retourne { ok, project, services:[{name,action}] }. */
export async function deployStack(ctx, inst, input, rep, { userId } = {}) {
  const policy = policyOf(inst.config);
  const stackName = normStackName(input.stackName);
  const { env, stored } = await resolveVars(ctx, inst, stackName, normEnvVars(input.envVars));
  const composeYaml = input.composeYaml ?? stored?.composeYaml;
  const docker = clientOf(ctx, inst.config);
  const snap = await snapshotFor(ctx, inst, { fresh: true });
  const v = validateStack(snap, composeYaml, { stackName, envVars: env, policy });
  if (!v.ok) throw new DmError(v.errors[0].code, { detail: v.errors[0].detail });
  const plan = v.plan;
  const existingNets = await docker.listNetworks().then((l) => l.map((n) => ({ name: n.Name })));
  const labelsBase = { [LBL.project]: plan.project, [LBL.managed]: 'true' };
  for (const n of plan.networks) {
    if (n.external) continue;
    rep.step('creating', { network: n.name });
    await ensureNetwork(docker, existingNets, n.name, labelsBase);
  }
  const knownVols = new Set(((await docker.listVolumes())?.Volumes ?? []).map((x) => x.Name));
  for (const vol of plan.volumes) if (!vol.external && !knownVols.has(vol.name)) { rep.step('creating', { volume: vol.name }); await docker.createVolume({ Name: vol.name, Labels: labelsBase }); }
  const current = (await docker.listContainers()).filter((c) => c.Labels?.[LBL.project] === plan.project);
  const results = [];
  for (const s of plan.services) {
    const volumes = s.volumes.map((x) => (x.type === 'volume' ? { ...x, source: plan.volumes.find((pv) => pv.key === x.source)?.name ?? x.source } : x));
    const envList = Object.entries(s.env).map(([k, val]) => `${k}=${val}`);
    const create = {
      name: s.containerName, Image: s.image, Env: envList, Cmd: s.command, Entrypoint: s.entrypoint, User: s.user, WorkingDir: s.workingDir, Hostname: s.hostname,
      Tty: s.tty, OpenStdin: s.stdinOpen, ExposedPorts: exposedOf(s.ports), Healthcheck: s.healthcheck,
      Labels: { ...s.labels, ...labelsBase, [LBL.service]: s.name, 'com.docker.compose.oneoff': 'False' },
      HostConfig: hostConfigOf({ ports: s.ports, volumes, restart: s.restart, memoryBytes: s.memoryBytes, cpus: s.cpus, networkMode: s.networkMode ?? s.networks[0]?.name, capAdd: s.capAdd, capDrop: s.capDrop, extraHosts: s.extraHosts }),
      ...(s.networkMode ? {} : { NetworkingConfig: { EndpointsConfig: Object.fromEntries(s.networks.map((n) => [n.name, { Aliases: [s.name] }])) } }),
    };
    const hash = sha({ create, vars: s.env });
    create.Labels[LBL.hash] = hash;
    const old = current.find((c) => c.Labels?.[LBL.service] === s.name);
    if (old && old.Labels?.[LBL.hash] === hash && old.State === 'running') { rep.step('running', { service: s.name, unchanged: true }); results.push({ name: s.name, action: 'unchanged' }); continue; }
    await pullIfNeeded(docker, s.image, 'always', rep, s.name);
    if (old) { rep.step('stopping', { service: s.name }); await docker.remove(old.Id, { force: true }); }
    rep.step('creating', { service: s.name });
    const { id } = await docker.createContainer(create);
    rep.step('starting', { service: s.name });
    await docker.start(id);
    const ok = await verifyRunning(docker, id, rep, s.name);
    results.push({ name: s.name, action: old ? 'recreated' : 'created', ok });
  }
  const names = new Set(plan.services.map((s) => s.name));
  for (const o of current.filter((c) => c.Labels?.[LBL.managed] === 'true' && !names.has(c.Labels?.[LBL.service]))) { rep.step('removing', { service: o.Labels[LBL.service] }); await docker.remove(o.Id, { force: true }); results.push({ name: o.Labels[LBL.service], action: 'removed' }); }
  // Sans nouveau YAML, la stack reste liée à son dépôt ; un YAML saisi sans liaison la détache.
  const repository = input.repository ?? (input.composeYaml === undefined ? stored?.repository ?? null : null);
  await saveStack(ctx, inst, { stackName, composeYaml, env, userId, repository });
  await refresh(ctx, inst);
  return { ok: results.every((r) => r.ok !== false), project: plan.project, services: results, warnings: v.warnings };
}

/** Orchestration commune : verrou par instance, audit, étape finale. `done` ne rejette jamais (résultat { ok:false, code }). */
export function startDeploy(ctx, inst, kind, input, { userId, source = 'ui' } = {}) {
  const deployId = newDeployId();
  const target = String(kind === 'stack' ? input?.stackName : kind === 'update' ? input?.spec?.name : input?.name ?? '').slice(0, 64);
  const rep = makeReporter(ctx, { deployId, instanceId: inst.id, userId: source === 'ui' ? userId : null, kind, target });
  if (active.has(inst.id)) return { deployId, done: Promise.resolve({ ok: false, code: 'deploy_in_progress', steps: [] }), rep, busy: true };
  active.add(inst.id);
  const done = (async () => {
    const timer = new AbortController();
    const t = setTimeout(() => timer.abort(), 15 * 60_000); t.unref?.();
    try {
      const r = await Promise.race([
        kind === 'stack' ? deployStack(ctx, inst, input, rep, { userId }) : kind === 'update' ? updateContainer(ctx, inst, input, rep) : deployContainer(ctx, inst, input, rep),
        new Promise((_, rej) => timer.signal.addEventListener('abort', () => rej(new DmError('TIMEOUT')))),
      ]);
      const failure = r.ok ? {} : { code: 'not_running' }; // la console ne clôt sur `error` que si un code est présent
      rep.step(r.ok ? 'done' : 'error', { ok: r.ok, ...failure });
      await audit(ctx, inst, `deploy.${kind}`, target, r.ok ? 'ok' : 'unhealthy', source === 'mcp' ? 'mcp' : userId);
      return { ...r, ...failure, steps: rep.steps };
    } catch (e) {
      const code = e.code ?? 'error';
      rep.step('error', { code, detail: e.detail ?? null });
      await audit(ctx, inst, `deploy.${kind}`, target, code, source === 'mcp' ? 'mcp' : userId);
      return { ok: false, code, detail: e.detail ?? null, steps: rep.steps };
    } finally { clearTimeout(t); active.delete(inst.id); }
  })();
  return { deployId, done, rep };
}

export { policyOf };
