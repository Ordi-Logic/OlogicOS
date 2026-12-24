// Fournisseur Compose du déploiement d'applications (`federation.composeDeploy`) : valide une stack, la rend sous forme
// normalisée (hôte Linux sans instance Docker), la déploie et la supprime sur une instance. Aucun secret dans les erreurs.
import { DmError } from './validate.js';
import { clientOf, refresh, snapshotFor } from './actions.js';
import { parseCompose } from './compose.js';
import { deployStack, portConflicts } from './deployer.js';
import { normStackName, policyOf } from './deploy-validate.js';
import { dropStack } from './stacks-store.js';
import { audit } from './state.js';

const PROJECT = 'com.docker.compose.project';
const policy = (allowSocket) => ({ roots: [], allowSocket: allowSocket === true, allowHostNetwork: false });
const varsOf = (env) => Object.fromEntries(env.map((e) => [e.key, e.value]));

/** Variables `${NOM}` lues par le YAML sans valeur ni défaut : elles seraient remplacées par une chaîne vide. */
export function undeclared(yaml, known) {
  const out = new Set();
  for (const m of String(yaml).replace(/\$\$/g, '').matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(:?-)?/g)) if (!m[2] && !known.has(m[1])) out.add(m[1]);
  return [...out];
}

/** Plan interprété → fichier Compose JSON ne contenant que ce qui a été validé. `$` doublé : plus aucune interpolation. */
export function toComposeFile(plan) {
  const lit = (v) => (typeof v === 'string' ? v.replace(/\$/g, '$$$$') : Array.isArray(v) ? v.map(lit) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, lit(x)])) : v);
  const ns = (n) => (n === undefined ? undefined : `${n}ns`);
  const services = Object.fromEntries(plan.services.map((s) => [s.name, {
    image: s.image, container_name: s.containerName, command: s.command, entrypoint: s.entrypoint, environment: s.env, restart: s.restart, labels: s.labels,
    ports: s.ports.map((p) => ({ target: p.containerPort, published: String(p.hostPort), protocol: p.protocol, ...(p.hostIp ? { host_ip: p.hostIp } : {}) })),
    volumes: s.volumes.map((v) => ({ type: v.type, source: v.source, target: v.target, read_only: v.readOnly === true })),
    ...(s.networkMode ? { network_mode: s.networkMode } : { networks: s.networks.map((n) => n.alias) }),
    depends_on: s.dependsOn, user: s.user, working_dir: s.workingDir, hostname: s.hostname, cap_add: s.capAdd, cap_drop: s.capDrop, tty: s.tty, stdin_open: s.stdinOpen, extra_hosts: s.extraHosts,
    mem_limit: s.memoryBytes, cpus: s.cpus,
    healthcheck: s.healthcheck && { test: s.healthcheck.Test, interval: ns(s.healthcheck.Interval), timeout: ns(s.healthcheck.Timeout), retries: s.healthcheck.Retries, start_period: ns(s.healthcheck.StartPeriod) },
  }]));
  const named = (list) => Object.fromEntries(list.map((x) => [x.key, { name: x.name, ...(x.external ? { external: true } : {}) }]));
  return JSON.stringify(lit({ name: plan.project, services, networks: named(plan.networks), volumes: named(plan.volumes) }), null, 1);
}

export const createComposeDeployer = (ctx) => ({
  /** Erreurs [{ code, detail }] ; vide = stack exécutable. */
  validate({ yaml, env, allowSocket }) {
    const missing = undeclared(yaml, new Set(env.map((e) => e.key)));
    if (missing.length) return missing.map((name) => ({ code: 'missing_variable', detail: name }));
    try { parseCompose(yaml, { stackName: 'exemple', vars: varsOf(env), policy: policy(allowSocket) }); return []; }
    catch (e) { if (!(e instanceof DmError)) throw e; return [{ code: e.code, detail: e.detail ?? null }]; }
  },

  render({ stackName, yaml, env, allowSocket }) {
    const plan = parseCompose(yaml, { stackName, vars: varsOf(env), policy: policy(allowSocket) });
    return { content: toComposeFile(plan), ports: plan.services.flatMap((s) => s.ports.map(({ hostPort, protocol }) => ({ hostPort, protocol }))) };
  },

  /** Déploie une stack NEUVE : jamais de mise à jour silencieuse d'une stack du même nom. */
  async deploy(instanceId, { stackName, yaml, env, userId = null, log = () => {}, onStarted = () => {} }) {
    const inst = await ctx.getInstance(instanceId);
    const plan = parseCompose(yaml, { stackName, vars: varsOf(env), policy: policyOf(inst.config) });
    const existing = await clientOf(ctx, inst.config).listContainers({ all: true });
    if (existing.some((c) => c.Labels?.[PROJECT] === plan.project)) throw new DmError('CONFLICT');
    const snap = await snapshotFor(ctx, inst, { fresh: true });
    if (portConflicts(snap, plan.services.flatMap((s) => s.ports)).length) throw new DmError('port_conflict');
    const rep = {
      step: (phase, x = {}) => { if (!(phase === 'pulling' && x.pct === 0)) log(`${phase} ${x.service ?? x.volume ?? x.network ?? ''}`.trim()); },
      layer() {}, resetLayers() {}, log() {},
    };
    onStarted();
    let result = 'error';
    try {
      const r = await deployStack(ctx, inst, { stackName, composeYaml: yaml, envVars: env }, rep, { userId });
      result = r.ok ? 'ok' : 'unhealthy';
      return { ok: r.ok };
    } catch (e) { result = e.code ?? 'error'; throw e; } finally { await audit(ctx, inst, 'deploy.stack', plan.project, result, userId); }
  },

  /** Supprime conteneurs, volumes et réseaux de la stack (nettoyage explicite d'un déploiement échoué). */
  async remove(instanceId, stackName, { userId = null } = {}) {
    const inst = await ctx.getInstance(instanceId);
    const project = normStackName(stackName);
    const docker = clientOf(ctx, inst.config);
    const mine = (l) => l?.[PROJECT] === project;
    for (const c of (await docker.listContainers({ all: true })).filter((x) => mine(x.Labels))) await docker.remove(c.Id, { force: true });
    for (const v of ((await docker.listVolumes())?.Volumes ?? []).filter((x) => mine(x.Labels))) await docker.removeVolume(v.Name, { force: true });
    for (const n of (await docker.listNetworks()).filter((x) => mine(x.Labels))) await docker.removeNetwork?.(n.Id);
    await dropStack(ctx, inst, project);
    await audit(ctx, inst, 'deploy.stack.cleanup', project, 'ok', userId);
    await refresh(ctx, inst);
  },
});
