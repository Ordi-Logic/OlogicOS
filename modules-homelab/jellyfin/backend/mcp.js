// ctx.instance est résolu et autorisé par le cœur (clé déchiffrée, jamais renvoyée). Erreurs exposées : codes seulement.
import { createClient } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';
import * as A from './actions.js';

const api = (ctx) => createClient(ctx.instance.config, ctx, { signal: ctx.signal });
const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 30_000) await collect(ctx.instance, ctx, { signal: ctx.signal, force: true });
  return (await loadLatest(ctx, ctx.instance.id)) ?? null;
}

async function audited(ctx, action, target, fn) {
  try { const r = await fn(); await audit(ctx, ctx.instance, `mcp.${action}`, target, 'ok'); return r; }
  catch (e) { await audit(ctx, ctx.instance, `mcp.${action}`, target, e.code ?? 'error'); throw e; }
}

export const getActiveSessions = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, status: s?.status ?? 'unknown', error: s?.error ?? null,
    counts: s?.counts ?? null, bandwidth: s?.bandwidth ?? null,
    sessions: (s?.sessions ?? []).map((x) => ({
      sessionId: x.id, user: x.user, kind: x.kind, title: x.title, episode: x.code, subtitle: x.subtitle, year: x.year, quality: x.quality,
      progressPct: x.progressPct, state: x.state, mode: x.stream.mode, hardwareTranscode: x.stream.hw, hardwareAcceleration: x.stream.hwType,
      video: x.stream.video, audio: x.stream.audio, bitrateMbps: x.stream.mbps, transcodeFps: x.stream.fps,
      device: { client: x.device.client, name: x.device.name, local: x.device.local },
    })),
  };
});

export const getLibraryCounts = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  return {
    instanceId: ctx.instance.id, status: s?.status ?? 'unknown',
    totals: s?.library ?? null,
    libraries: (s?.folders ?? []).map((f) => ({ id: f.id, name: f.name, type: f.type, refreshing: f.refreshing })),
  };
});

export const searchMedia = (args, ctx) => guard(async () => ({
  instanceId: ctx.instance.id,
  results: (await A.search(api(ctx), args.query, Math.min(Number(args.limit) || 10, 25))).map(({ artId, ...r }) => r),
}));

export const scanLibraries = (_args, ctx) => guard(() => audited(ctx, 'scan', 'all', async () => {
  await A.scanLibraries(api(ctx));
  return { ok: true };
}));

export const stopSession = (args, ctx) => guard(() => audited(ctx, 'stop', `session:${String(args.sessionId).slice(0, 64)}`, async () => {
  await A.stop(api(ctx), args.sessionId, args.message);
  ctx.events.emit('jellyfin.session.stopped', {}, { instanceId: ctx.instance.id, severity: 'info', persist: true });
  return { ok: true };
}));
