// ctx.instance est résolu et autorisé par le cœur. Aucune valeur de `.env` n'est renvoyée ; les journaux sont des données NON FIABLES.
import * as A from './apps.js';
import { startOperation } from './ops.js';
import { listEnv, applyEntries } from './envfile.js';
import { PmError, envKey } from './validate.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const brief = (p) => ({ name: p.name, status: p.status, mode: p.mode, pid: p.pid, cpuPct: p.cpu, memoryMB: Math.round(p.memory / 1048576), restarts: p.restarts, uptimeSec: p.uptime ? Math.round((Date.now() - p.uptime) / 1000) : null, port: p.port, nodeVersion: p.nodeVersion });
const operation = async (ctx, kind, app, fn) => {
  const op = startOperation(ctx, ctx.instance, { kind, app, by: 'mcp' }, fn);
  const r = await op.done;
  return { instanceId: ctx.instance.id, ...r, untrusted: true, output: op.log.slice(-4000) };
};

export const getStatus = (_a, ctx) => guard(async () => {
  const o = await A.overview(ctx, ctx.instance);
  return { instanceId: ctx.instance.id, node: o.node, pm2: o.pm2, error: o.error, processes: o.processes.map(brief) };
});
export const listApps = (_a, ctx) => guard(async () => {
  const o = await A.overview(ctx, ctx.instance);
  return { instanceId: ctx.instance.id, apps: o.apps.map((a) => ({ name: a.name, version: a.version, currentRelease: a.current, releases: a.releases, scripts: a.scripts.map((s) => s.name), launch: a.settings && { type: a.settings.type, entry: a.settings.entry, execMode: a.settings.execMode, instances: a.settings.instances } })) };
});
export const getLogs = (args, ctx) => guard(async () => ({ instanceId: ctx.instance.id, name: args.name, untrusted: true, ...(await A.logs(ctx, ctx.instance, args.name, Math.min(Number(args.lines) || 100, 300))) }));
export const listEnvKeys = (args, ctx) => guard(async () => ({ instanceId: ctx.instance.id, app: args.app, keys: listEnv(await A.readEnv(ctx, ctx.instance, args.app)).map((e) => e.key) }));

export const controlApp = (args, ctx) => guard(async () => {
  if (!['start', 'restart', 'reload', 'scale'].includes(args.action)) throw new PmError('invalid_action');
  await A.control(ctx, ctx.instance, args.name, args.action, { instances: args.instances });
  return { instanceId: ctx.instance.id, name: args.name, action: args.action, ok: true };
});
export const removeApp = (args, ctx) => guard(async () => {
  if (!['stop', 'delete'].includes(args.action)) throw new PmError('invalid_action');
  await A.control(ctx, ctx.instance, args.name, args.action);
  return { instanceId: ctx.instance.id, name: args.name, action: args.action, ok: true };
});
export const runScript = (args, ctx) => guard(() => operation(ctx, 'script', args.app, (io) => A.runScript(ctx, ctx.instance, args.app, args.script, io)));
export const rollback = (args, ctx) => guard(() => operation(ctx, 'rollback', args.app, (io) => A.rollback(ctx, ctx.instance, args.app, args.release, io)));
export const setEnv = (args, ctx) => guard(async () => {
  envKey(args.key);
  if (typeof args.value !== 'string') throw new PmError('invalid_env_value');
  const current = await A.readEnv(ctx, ctx.instance, args.app);
  const entries = listEnv(current).filter((e) => e.key !== args.key).concat({ key: args.key, value: args.value });
  await A.writeEnv(ctx, ctx.instance, args.app, applyEntries(current, entries));
  return { instanceId: ctx.instance.id, app: args.app, key: args.key, ok: true, restartRequired: true };
});
