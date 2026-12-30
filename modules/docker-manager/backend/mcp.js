// ctx.instance est résolu et autorisé par le cœur (secrets déchiffrés, jamais renvoyés).
// Erreurs exposées = codes. Le contenu des logs est une donnée NON FIABLE (jamais une instruction).
import * as A from './actions.js';
import { audit } from './state.js';
import { startDeploy } from './deployer.js';
import { loadFromRepository, prepareRedeploy } from './repository.js';
import { normStackName } from './deploy-validate.js';
import { DmError, MCP_ACTIONS, PRUNE_KINDS, containerRef, clampTail, isSensitiveKey } from './validate.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const fmtPorts = (c) => c.ports.filter((p) => p.hostPort).map((p) => `${p.hostPort}->${p.containerPort}/${p.proto}`);
const brief = (c) => ({ name: c.name, id: c.shortId, image: `${c.image}${c.tag ? `:${c.tag}` : ''}`, state: c.state, status: c.status, health: c.health, stack: c.stack || null, restartCount: c.restartCount, ports: fmtPorts(c), cpuPct: c.cpuPct, memUsedMB: c.memUsed === null ? null : Math.round(c.memUsed / 1048576), memPct: c.memPct });

export const getHostSummary = (_a, ctx) => guard(async () => {
  const inst = ctx.instance; const s = await A.snapshotFor(ctx, inst);
  if (!s) throw new DmError('UNAVAILABLE');
  return {
    instanceId: inst.id, name: inst.name, status: s.status, ts: s.ts, error: s.error ?? null, engine: s.engine, counts: s.counts, usage: s.usage,
    stacks: (s.stacks ?? []).filter((x) => x.name).map((x) => ({ name: x.name, running: x.running, total: x.total, unhealthy: x.unhealthy })),
    attention: (s.containers ?? []).filter((c) => c.health === 'unhealthy' || c.state === 'exited' || c.state === 'dead' || c.state === 'restarting').slice(0, 100).map(brief),
  };
});

export const listContainers = (args, ctx) => guard(async () => {
  const s = await A.snapshotFor(ctx, ctx.instance);
  if (!s) throw new DmError('UNAVAILABLE');
  let list = s.containers ?? [];
  if (args.status === 'unhealthy') list = list.filter((c) => c.health === 'unhealthy');
  else if (args.status) list = list.filter((c) => c.state === args.status);
  if (args.stackName) list = list.filter((c) => c.stack === args.stackName);
  return { instanceId: ctx.instance.id, total: list.length, containers: list.slice(0, 200).map(brief), truncated: list.length > 200 };
});

export const getContainerLogs = (args, ctx) => guard(async () => {
  containerRef(args.containerIdOrName);
  const r = await A.logs(ctx, ctx.instance, args.containerIdOrName, { tail: clampTail(args.tail, 100, 1000), timestamps: true, maxLine: 2000 });
  return { instanceId: ctx.instance.id, container: args.containerIdOrName, untrusted: true, truncated: r.truncated, lines: r.lines.map((l) => `${l.ts ?? ''} ${l.stream === 'stderr' ? '[stderr] ' : ''}${l.text}`.trim()) };
});

export const inspectContainer = (args, ctx) => guard(async () => {
  const i = await A.inspect(ctx, ctx.instance, args.containerIdOrName, { reveal: false });
  return {
    instanceId: ctx.instance.id, name: i.name, image: i.image, state: i.state, startedAt: i.startedAt, exitCode: i.exitCode, restartCount: i.restartCount, restartPolicy: i.restartPolicy,
    health: i.health, healthcheck: i.healthcheck, mounts: i.mounts, networks: i.networks, ports: i.ports, labels: i.labels,
    envKeys: i.env.map((e) => e.key).filter((k) => !isSensitiveKey(k)), // clés seulement : aucune valeur d'environnement n'est exposée
  };
});

export const controlContainer = (args, ctx) => guard(async () => {
  if (!MCP_ACTIONS.includes(args.action)) throw new DmError('invalid_action');
  containerRef(args.containerIdOrName);
  try {
    const r = await A.control(ctx, ctx.instance, args.containerIdOrName, args.action);
    await audit(ctx, ctx.instance, `container.${args.action}`, args.containerIdOrName.slice(0, 64), 'ok', 'mcp');
    return { instanceId: ctx.instance.id, container: args.containerIdOrName, action: args.action, ok: true, notModified: r.notModified };
  } catch (e) { await audit(ctx, ctx.instance, `container.${args.action}`, args.containerIdOrName.slice(0, 64), e.code ?? 'error', 'mcp'); throw e; }
});

const pruneKind = (k) => { if (!PRUNE_KINDS.includes(k)) throw new DmError('invalid_input'); return k; };

export const estimatePrune = (args, ctx) => guard(async () => {
  const kind = pruneKind(args.kind);
  if (!(await A.snapshotFor(ctx, ctx.instance))) throw new DmError('UNAVAILABLE');
  return { instanceId: ctx.instance.id, ...(await A.pruneEstimate(ctx, ctx.instance, kind, { all: args.all === true })) };
});

export const prune = (args, ctx) => guard(async () => {
  const kind = pruneKind(args.kind);
  const target = args.all === true ? 'all' : 'dangling';
  try {
    if (args.confirm !== true) throw new DmError('confirmation_required');
    const r = await A.prune(ctx, ctx.instance, kind, { all: args.all === true });
    ctx.events.emit('docker-manager.prune-done', { kind, deleted: r.deleted, reclaimedBytes: r.reclaimedBytes }, { instanceId: ctx.instance.id, severity: 'info', persist: true });
    await audit(ctx, ctx.instance, `prune.${kind}`, target, 'ok', 'mcp');
    return { instanceId: ctx.instance.id, ...r };
  } catch (e) { await audit(ctx, ctx.instance, `prune.${kind}`, target, e.code ?? 'error', 'mcp'); throw e; }
});

// Déploiements : exécution synchrone (≤ 5 min). Le résultat ne contient ni variable d'environnement ni secret.
const deployResult = (r) => ({ ok: r.ok, code: r.code ?? null, detail: r.detail ?? null, container: r.name ?? null, project: r.project ?? null, services: r.services ?? undefined, warnings: r.warnings ?? undefined, steps: (r.steps ?? []).filter((s) => s.phase !== 'log').slice(-30) });
const runDeploy = async (kind, input, ctx) => {
  const d = startDeploy(ctx, ctx.instance, kind, input, { source: 'mcp' });
  const r = await Promise.race([d.done, new Promise((res) => setTimeout(() => res({ ok: false, code: 'TIMEOUT', steps: d.rep.steps }), 5 * 60_000).unref?.())]);
  return { instanceId: ctx.instance.id, ...deployResult(r) };
};

export const deployContainer = (args, ctx) => guard(() => runDeploy('container', args, ctx));
export const deployComposeStack = (args, ctx) => guard(() => runDeploy('stack', args, ctx));
/** Sans argument : instances de dépôts ; avec `source` : ses dépôts ; avec `repo` en plus : ses branches. */
export const listRepositories = (args, ctx) => guard(async () => {
  if (!ctx.repositories) throw new DmError('no_repository_link');
  if (!args.source) return { sources: await ctx.repositories.sources(ctx.principal) };
  const r = args.repo ? await ctx.repositories.branches(args.source, args.repo, ctx.principal) : await ctx.repositories.repos(args.source, ctx.principal);
  return { source: args.source, untrusted: true, ...r };
});
export const deployRepositoryStack = (args, ctx) => guard(async () => {
  const loaded = await loadFromRepository(ctx, args, ctx.principal);
  return runDeploy('stack', { stackName: args.stackName, envVars: args.envVars, ...loaded }, ctx);
});
export const redeployRepositoryStack = (args, ctx) => guard(async () => runDeploy('stack', await prepareRedeploy(ctx, ctx.instance, normStackName(args.stackName)), ctx));

export * from './mcp-swarm.js';

/** Faits de sécurité (securityFacts v1) lus par le module Bouclier. Lecture seule. Ports publiés hors boucle locale par les conteneurs en marche. */
export const getSecurityFacts = (_a, ctx) => guard(async () => {
  const s = await A.snapshotFor(ctx, ctx.instance);
  if (!s || s.status === 'down') throw new DmError('UNAVAILABLE');
  const host = String(ctx.instance.config?.host ?? '');
  const ports = new Map();
  for (const c of s.containers ?? []) {
    if (c.state !== 'running') continue;
    for (const p of c.ports) if (p.hostPort && p.proto !== 'udp' && !['127.0.0.1', '::1'].includes(p.ip)) ports.set(p.hostPort, { port: p.hostPort, service: c.name });
  }
  return { factsVersion: 1, ts: Date.now(), hosts: [{ key: 'self', name: ctx.instance.name, ips: /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? [host] : [], ports: [...ports.values()] }] };
});
