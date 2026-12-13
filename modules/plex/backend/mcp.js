// ctx.instance est résolu et autorisé par le cœur (jeton déchiffré, jamais renvoyé). Erreurs exposées : codes seulement.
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
      progressPct: x.progressPct, state: x.state, mode: x.stream.mode, hardwareTranscode: x.stream.hw,
      video: x.stream.video, audio: x.stream.audio, bandwidthMbps: x.stream.mbps, transcodeSpeed: x.stream.speed,
      device: { product: x.device.product, platform: x.device.platform, local: x.device.local },
    })),
  };
});

export const listLibraries = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  const libs = s?.libraries ?? [];
  const sum = (type, key = 'count') => libs.filter((l) => l.type === type).reduce((a, l) => a + (l[key] ?? 0), 0);
  return {
    instanceId: ctx.instance.id, status: s?.status ?? 'unknown',
    libraries: libs.map((l) => ({ id: l.id, title: l.title, type: l.type, count: l.count, episodes: l.episodes, refreshing: l.refreshing, lastScan: l.scannedAt })),
    totals: { movies: sum('movie'), shows: sum('show'), episodes: sum('show', 'episodes') },
  };
});

export const searchMedia = (args, ctx) => guard(async () => ({
  instanceId: ctx.instance.id,
  results: await A.search(api(ctx), args.query, Math.min(Number(args.limit) || 10, 25)),
}));

export const scanLibrary = (args, ctx) => guard(() => audited(ctx, 'scan', `section:${args.sectionId}`, async () => {
  await A.scanLibrary(api(ctx), args.sectionId);
  return { ok: true, sectionId: String(args.sectionId) };
}));

export const terminateSession = (args, ctx) => guard(() => audited(ctx, 'terminate', `session:${String(args.sessionId).slice(0, 64)}`, async () => {
  await A.terminateSession(api(ctx), args.sessionId, args.reason);
  ctx.events.emit('plex.session.terminated', {}, { instanceId: ctx.instance.id, severity: 'info', persist: true });
  return { ok: true };
}));
