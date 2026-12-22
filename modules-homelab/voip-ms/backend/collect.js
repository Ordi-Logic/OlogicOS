// Collecte d'une instance VoIP.ms : solde, sous-comptes SIP + enregistrement, DIDs, SMS (incrémental), CDR.
// Une cible injoignable est un *résultat* ({status:'down'}), jamais une exception.
import { createClient, VoipError } from './client.js';
import { normalizeSms, easternDay, preview, countSegments } from './sms.js';
import { stateOf, persistSnapshot } from './state.js';
import * as store from './store.js';

const FAIL_BEFORE_DOWN = 2;
const CDR_EVERY_MS = 300_000;
const SMS_BACKFILL_DAYS = 14;
const MAX_ACCOUNTS = 25;
const MAX_NEW_SMS_EVENTS = 20;
const CONFIG_ERRORS = new Set(['AUTH', 'ip_not_enabled', 'api_disabled', 'invalid_request']);
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));
const num = (v) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : null; };
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v, max = 120) => String(v ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, max);
const ACCOUNT = /^[A-Za-z0-9_.@-]{1,64}$/;

export const parseBalance = (b) => ({
  current: num(b?.current_balance), spentToday: num(b?.spent_today), callsToday: num(b?.calls_today), timeToday: num(b?.time_today), spentTotal: num(b?.spent_total),
});

/** Liste blanche de champs : getSubAccounts renvoie aussi le mot de passe SIP, qui ne doit jamais sortir. */
export const parseSubAccount = (a) => ({
  account: str(a?.account, 64), description: str(a?.description), protocol: /iax/i.test(String(a?.protocol)) ? 'IAX2' : 'SIP',
  deviceType: str(a?.device_type, 60), callerid: str(a?.callerid_number, 30), internalExtension: str(a?.internal_extension, 20),
});

export function parseRegistration(r) {
  const regs = arr(r?.registrations).slice(0, 5).map((x) => ({
    server: str(x.server_hostname || x.server_name, 80), ip: str(x.register_ip, 45), port: num(x.register_port),
    userAgent: str(x.user_agent ?? x.useragent ?? x.register_useragent, 120), next: str(x.register_next, 40), transport: str(x.register_transport, 10),
  }));
  const reg = String(r?.registered).toLowerCase() === 'yes';
  return { registered: reg ? 'yes' : 'no', registrations: regs };
}

export function parseRouting(raw) {
  const s = String(raw ?? '');
  const i = s.indexOf(':');
  return i > 0 ? { type: s.slice(0, i).toLowerCase().slice(0, 12), value: s.slice(i + 1).slice(0, 80) } : { type: s ? s.toLowerCase().slice(0, 12) : 'none', value: '' };
}

export const parseDid = (d) => ({
  did: String(d?.did ?? '').replace(/\D/g, '').slice(-10), description: str(d?.note || d?.description, 80), routing: parseRouting(d?.routing),
  voicemail: str(d?.voicemail, 20), pop: str(d?.pop, 10), smsEnabled: String(d?.sms_enabled) === '1' || String(d?.sms_enabled).toLowerCase() === 'true',
  smsAvailable: String(d?.sms_available) === '1',
});

export function parseCdr(r, myDids) {
  const uniqueid = String(r?.uniqueid ?? '').trim();
  const date = new Date(`${String(r?.date ?? '').replace(' ', 'T')}Z`); // getCDR est appelé avec timezone=0 → UTC
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(uniqueid) || Number.isNaN(+date)) return null;
  const last10 = (s) => String(s ?? '').replace(/\D/g, '').slice(-10);
  const dispo = String(r.disposition ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
  const disposition = ['ANSWERED', 'NO ANSWER', 'BUSY', 'FAILED'].includes(dispo) ? dispo : 'FAILED';
  const dest = last10(r.destination);
  return {
    uniqueid, date, direction: myDids.has(dest) ? 'in' : 'out', callerid: str(r.callerid, 80), destination: str(r.destination, 40), description: str(r.description, 80),
    account: str(r.account, 64), disposition, answered: disposition === 'ANSWERED', seconds: num(r.seconds) ?? 0, duration: str(r.duration, 12), cost: num(r.total) ?? 0,
  };
}

/** Synchronise les SMS (une seule exécution simultanée par instance). Retourne { fetched, fresh }. */
export function syncSms(instance, ctx, api) {
  const st = stateOf(instance.id);
  if (st.smsRun) return st.smsRun;
  st.smsRun = (async () => {
    const cursor = st.smsCursor ?? await store.latestMessageDate(ctx, instance.id);
    const backfill = !cursor;
    const now = Date.now();
    const from = easternDay(cursor ? +cursor - 86_400_000 : now - SMS_BACKFILL_DAYS * 86_400_000);
    const to = easternDay(now + 86_400_000);
    const res = await api.call('getSMS', { from, to, limit: 1000 });
    const docs = arr(res.sms).map(normalizeSms).filter(Boolean);
    const fresh = await store.upsertMessages(ctx, instance.id, docs);
    const newest = docs.reduce((m, d) => (m === null || d.date > m ? d.date : m), cursor ?? null);
    if (newest) st.smsCursor = newest;
    // Premier import : l'historique n'est pas une « réception » (pas d'inondation d'événements).
    if (!backfill) {
      const incoming = fresh.filter((m) => m.direction === 'in');
      for (const m of incoming.slice(-MAX_NEW_SMS_EVENTS)) {
        // Texte tronqué, non persisté dans system_events : le Moteur d'Automatisation le reçoit en direct sur le bus.
        ctx.events.emit('voip-ms.sms.received', { id: m.id, did: m.did, from: m.contact, message: preview(m.message), segments: countSegments(m.message).segments }, { instanceId: instance.id, severity: 'info', persist: false });
      }
    }
    return { fetched: docs.length, fresh: fresh.length, backfill };
  })().finally(() => { st.smsRun = null; });
  return st.smsRun;
}

/** Webhook / action manuelle : synchronise les SMS puis rafraîchit les derniers messages du snapshot. */
export async function pollSms(instance, ctx, { signal } = {}) {
  const st = stateOf(instance.id);
  const api = createClient(instance.config ?? {}, ctx, { key: instance.id, signal });
  const r = await syncSms(instance, ctx, api);
  if (st.snapshot) { st.snapshot.recentSms = await store.listMessages(ctx, instance.id, { limit: 3 }); st.snapshot.smsAt = new Date().toISOString(); }
  return r;
}

function transitions(snap, ctx, instance, st, cfg) {
  const emit = (type, payload, severity, persist = true) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist });
  const threshold = Math.min(Math.max(Number(cfg.lowBalanceThreshold) || 10, 1), 500);
  const cur = snap.balance?.current;
  if (cur !== null && cur !== undefined) {
    if (cur < threshold && !st.balanceLow) { st.balanceLow = true; emit('voip-ms.balance.low', { balance: cur, threshold }, 'warning'); }
    else if (cur >= threshold && st.balanceLow) { st.balanceLow = false; emit('voip-ms.balance.recovered', { balance: cur, threshold }, 'info'); }
  }
  const seen = new Set();
  for (const a of snap.sip) {
    if (a.registered === 'unknown') continue;
    seen.add(a.account);
    const prev = st.sipPrev.get(a.account);
    if (prev === 'yes' && a.registered === 'no') emit('voip-ms.sip.unregistered', { account: a.account }, 'warning');
    else if (prev === 'no' && a.registered === 'yes') emit('voip-ms.sip.registered', { account: a.account }, 'info');
    st.sipPrev.set(a.account, a.registered);
  }
  for (const k of st.sipPrev.keys()) if (!seen.has(k) && !snap.sip.some((a) => a.account === k && a.registered === 'unknown')) st.sipPrev.delete(k);
}

/**
 * Collecte une instance. `pollingIntervalSec` : le scheduler tourne à tick fixe (30 s) ; on saute les ticks trop rapprochés.
 */
export function collect(instance, ctx, opts = {}) {
  const st = stateOf(instance.id);
  if (st.running) return st.running;
  st.running = run(instance, ctx, st, opts).finally(() => { st.running = null; });
  return st.running;
}

async function run(instance, ctx, st, { signal, force = false } = {}) {
  const cfg = instance.config ?? {};
  const every = Math.min(Math.max(Number(cfg.pollingIntervalSec) || 60, 30), 3600) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  st.lastAt = now;

  let api;
  try { api = createClient(cfg, ctx, { key: instance.id, signal }); } catch (e) { return finish(instance, ctx, st, 'down', e.code ?? 'AUTH', null); }

  const balance = await wrap(api.call('getBalance', { advanced: true }));
  if (!balance.ok) {
    if (CONFIG_ERRORS.has(balance.code)) return finish(instance, ctx, st, 'down', balance.code, null); // identifiants / IP / API : inutile d'insister
    st.failures++;
    if (st.failures >= FAIL_BEFORE_DOWN) return finish(instance, ctx, st, 'down', balance.code, null);
    return finish(instance, ctx, st, 'degraded', balance.code, null);
  }
  st.failures = 0;

  const unavailable = [];
  const note = (section, r) => { if (!r.ok) unavailable.push({ section, code: r.code }); return r.ok; };
  const prev = st.snapshot;

  const subs = await wrap(api.call('getSubAccounts'));
  let sip = prev?.sip ?? [];
  if (note('sip', subs)) {
    const accounts = arr(subs.v.accounts).map(parseSubAccount).filter((a) => ACCOUNT.test(a.account)).slice(0, MAX_ACCOUNTS);
    sip = [];
    for (const a of accounts) {
      if (signal?.aborted) break;
      const r = await wrap(api.call('getRegistrationStatus', { account: a.account }));
      sip.push(r.ok ? { ...a, ...parseRegistration(r.v) } : { ...a, registered: 'unknown', registrations: [] });
    }
  }

  const dids = await wrap(api.call('getDIDsInfo'));
  let didList = prev?.dids ?? [];
  if (note('dids', dids)) didList = arr(dids.v.dids).map(parseDid).filter((d) => d.did.length === 10);

  if (cfg.enableSmsPolling !== false) {
    const r = await wrap(syncSms(instance, ctx, api));
    note('sms', r);
  }

  if (!st.cdrAt || Date.now() - st.cdrAt >= Math.max(CDR_EVERY_MS, every) || force) {
    const mine = new Set(didList.map((d) => d.did));
    const r = await wrap((async () => {
      const day = (ms) => new Date(ms).toISOString().slice(0, 10);
      const res = await api.call('getCDR', { date_from: day(Date.now() - 7 * 86_400_000), date_to: day(Date.now() + 86_400_000), timezone: 0, answered: true, noanswer: true, busy: true, failed: true });
      await store.upsertCalls(ctx, instance.id, arr(res.cdr).map((c) => parseCdr(c, mine)).filter(Boolean));
    })());
    if (note('cdr', r)) st.cdrAt = Date.now();
  }

  const snap = {
    ts: new Date().toISOString(), status: unavailable.length ? 'degraded' : 'ok',
    balance: parseBalance(balance.v.balance), sip, dids: didList,
    counts: { sipTotal: sip.length, sipRegistered: sip.filter((a) => a.registered === 'yes').length, dids: didList.length, smsDids: didList.filter((d) => d.smsEnabled).length },
    recentSms: await store.listMessages(ctx, instance.id, { limit: 3 }).catch(() => prev?.recentSms ?? []),
    recentCalls: await store.listCalls(ctx, instance.id, { limit: 3 }).catch(() => prev?.recentCalls ?? []),
    unavailable,
  };
  transitions(snap, ctx, instance, st, cfg);
  return finish(instance, ctx, st, snap.status, null, snap);
}

async function finish(instance, ctx, st, status, error, snap) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  if (status === 'down' && st.prevStatus !== 'down') emit('voip-ms.account.down', { error }, 'warning');
  else if (status !== 'down' && st.prevStatus === 'down') emit('voip-ms.account.recovered', {}, 'info');
  st.prevStatus = status;
  const snapshot = snap ?? { ...(st.snapshot ?? {}), ts: new Date().toISOString(), status, ...(error ? { error } : {}) };
  if (!snap && error) snapshot.error = error;
  if (snap) delete snapshot.error;
  st.snapshot = snapshot;
  await persistSnapshot(ctx, instance.id, snapshot);
  ctx.events.emit('voip-ms.metrics', { status, ...(snap ? { balance: snap.balance.current, sipRegistered: snap.counts.sipRegistered, sipTotal: snap.counts.sipTotal } : { error }) }, { instanceId: instance.id, severity: 'info', persist: false });
  return { status, error: error ?? undefined };
}

export { VoipError };
