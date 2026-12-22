// Actions partagées par les routes HTTP et les outils MCP : envoi de SMS, routage d'un DID. Erreurs = codes.
import { VoipError } from './client.js';
import * as S from './sms.js';
import * as store from './store.js';
import { stateOf, audit } from './state.js';
import { pollSms, parseDid } from './collect.js';

const ROUTING_TYPES = new Set(['account', 'fwd', 'vm', 'ivr', 'queue', 'sys']);
const VALUE = /^[A-Za-z0-9_.@-]{1,64}$/;

async function didsOf(api, inst, ctx) {
  const snap = stateOf(inst.id).snapshot;
  if (snap?.dids?.length) return snap.dids;
  const r = await api.call('getDIDsInfo');
  return (r.dids ?? []).map(parseDid);
}

/** Valide et envoie. Retourne { results, segments, did }. Le texte du message n'est ni audité ni émis. */
export async function sendSms(api, ctx, inst, { did, destinations, message }, { userId, via = 'api', sleep } = {}) {
  validateOrThrow(message);
  const dsts = S.validateRecipients(destinations);
  const from = S.normalizeNanp(did || inst.config?.defaultDid || '');
  const mine = await didsOf(api, inst, ctx);
  const d = mine.find((x) => x.did === from);
  if (!d) throw new VoipError('unknown_did');
  if (d.smsEnabled === false) throw new VoipError('sms_not_enabled');
  const results = await S.sendMessages(api, { did: from, destinations: dsts, message }, {
    sleep,
    onSent: async ({ dst, message: chunk, id }) => {
      // Insertion locale uniquement si VoIP.ms a renvoyé l'identifiant (sinon la synchro l'importera sans doublon).
      if (id) await store.upsertMessages(ctx, inst.id, [{ id: String(id), date: new Date(), direction: 'out', did: from, contact: dst, message: chunk, media: [], segments: 1 }]).catch(() => {});
    },
  });
  const ok = results.filter((r) => r.ok).length;
  const segments = results.reduce((n, r) => n + r.segments, 0);
  ctx.events.emit('voip-ms.sms.sent', { did: from, recipients: dsts.length, delivered: ok, segments }, { instanceId: inst.id, severity: 'info', persist: false });
  await audit(ctx, inst, `${via}.sms.send`, `did:${from};n:${dsts.length}`, ok === dsts.length ? 'ok' : ok ? 'partial' : (results[0]?.code ?? 'error'), userId);
  pollSms(inst, ctx).catch(() => {}); // rapproche l'historique (idempotent)
  return { did: from, results, segments, delivered: ok };
}
function validateOrThrow(m) { S.validateMessage(m); }

/**
 * Change la destination d'un DID : { type, value } → setDIDRouting("type:value") ; type 'fwd' avec phoneNumber
 * crée d'abord un renvoi (setForwarding) puis route vers "fwd:<id>".
 */
export async function setRouting(api, ctx, inst, { did, routing }, { userId } = {}) {
  const number = S.normalizeNanp(did);
  const mine = await didsOf(api, inst, ctx);
  if (!mine.some((d) => d.did === number)) throw new VoipError('unknown_did');
  if (!routing || !ROUTING_TYPES.has(routing.type)) throw new VoipError('invalid_input');
  let value = routing.value;
  if (routing.type === 'fwd' && routing.phoneNumber !== undefined) {
    const phone = S.normalizeNanp(routing.phoneNumber);
    const r = await api.call('setForwarding', { phone_number: phone, description: 'OlogicOS' });
    value = String(r.forwarding ?? '');
  }
  if (typeof value !== 'string' || !VALUE.test(value)) throw new VoipError('invalid_input');
  await api.call('setDIDRouting', { did: number, routing: `${routing.type}:${value}` });
  await audit(ctx, inst, 'did.routing', `did:${number};to:${routing.type}`, 'ok', userId);
  const snap = stateOf(inst.id).snapshot;
  const row = snap?.dids?.find((d) => d.did === number);
  if (row) row.routing = { type: routing.type, value };
  return { ok: true, did: number, routing: { type: routing.type, value } };
}
