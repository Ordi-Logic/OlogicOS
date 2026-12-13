// ctx.instance est résolu et autorisé par le cœur (secrets déchiffrés, jamais renvoyés). Erreurs exposées : codes seulement.
import { createClient } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest } from './state.js';
import { sendSms as doSend } from './actions.js';
import * as store from './store.js';
import * as S from './sms.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const api = (ctx) => createClient(ctx.instance.config, ctx, { key: ctx.instance.id, signal: ctx.signal });

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { signal: ctx.signal, force: true });
  return loadLatest(ctx, ctx.instance.id);
}

export const getAccountStatus = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, status: s?.status ?? 'unknown', error: s?.error ?? null,
    balance: s?.balance ?? null, counts: s?.counts ?? null,
    subAccounts: (s?.sip ?? []).map((a) => ({ account: a.account, description: a.description, protocol: a.protocol, registered: a.registered, registrations: a.registrations })),
    dids: (s?.dids ?? []).map((d) => ({ did: d.did, description: d.description, routing: d.routing, smsEnabled: d.smsEnabled })),
  };
});

export const getRecentSms = (args, ctx) => guard(async () => {
  const contact = args.contact ? S.normalizeNanp(args.contact) : undefined;
  const did = args.did ? S.normalizeNanp(args.did) : undefined;
  const messages = await store.listMessages(ctx, ctx.instance.id, { contact, did, direction: args.direction, q: args.search?.trim() || undefined, limit: Math.min(Number(args.limit) || 20, 100) });
  return { instanceId: ctx.instance.id, count: messages.length, messages: messages.map(({ media, ...m }) => ({ ...m, mms: media?.length ?? 0 })) };
});

export const getRecentCalls = (args, ctx) => guard(async () => {
  const calls = await store.listCalls(ctx, ctx.instance.id, { filter: args.missedOnly ? 'missed' : 'all', limit: Math.min(Number(args.limit) || 20, 100) });
  return { instanceId: ctx.instance.id, count: calls.length, calls };
});

export const sendSms = (args, ctx) => guard(async () => {
  const r = await doSend(api(ctx), ctx, ctx.instance, { did: args.did, destinations: [args.destination], message: args.message }, { via: 'mcp' });
  const one = r.results[0];
  if (!one.ok) throw Object.assign(new Error(one.code), { code: one.code });
  return { ok: true, did: r.did, destination: one.dst, segments: one.segments };
});
