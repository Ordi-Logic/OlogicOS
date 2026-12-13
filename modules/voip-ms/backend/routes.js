import { createHash, timingSafeEqual } from 'node:crypto';
import { createClient, lookupPublicIp, VoipError } from './client.js';
import { collect, pollSms, parseDid } from './collect.js';
import { stateOf, loadLatest } from './state.js';
import * as store from './store.js';
import * as S from './sms.js';
import { sendSms, setRouting } from './actions.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const idParams = { type: 'object', required: ['instanceId'], properties: { instanceId: str(64) } };
const CONTACT = '^[A-Za-z0-9+._-]{1,32}$';

// Code → statut HTTP. Jamais de message brut (VoipError ne porte qu'un code).
function toHttp(e) {
  const c = e.code ?? 'error';
  const statusCode = ['invalid_input', 'invalid_request', 'unknown_did', 'sms_not_enabled'].includes(c) ? 400 : c === 'NOT_FOUND' ? 404 : 502;
  return Object.assign(new Error(c), { statusCode });
}
const digest = (s) => createHash('sha256').update(String(s)).digest();

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const apiOf = (inst, opts) => createClient(inst.config, ctx, { key: inst.id, ...opts });
  // getInstance d'abord : 404 si l'instance n'appartient pas au module.
  const run = (fn) => async (req, reply) => {
    const inst = await getInstance(req.params.instanceId);
    try { return await fn(inst, req, reply); } catch (e) { if (e instanceof VoipError) throw toHttp(e); throw e; }
  };

  // ── Lecture (mémoire / Mongo, aucun appel VoIP.ms) ──────────────────────────────────────────
  router.get('/:instanceId/latest', { schema: { params: idParams } }, run(async (inst) => ({ instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) })));

  router.get('/:instanceId/conversations', { schema: { params: idParams, querystring: { type: 'object', properties: { q: str(100) } } } },
    run(async (inst, req) => ({ conversations: await store.listConversations(ctx, inst.id, { q: req.query.q?.trim() || undefined }) })));

  router.get('/:instanceId/messages', {
    schema: { params: idParams, querystring: { type: 'object', properties: { contact: { type: 'string', pattern: CONTACT }, before: str(40), q: str(100), limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 } } } },
  }, run(async (inst, req) => {
    const q = req.query;
    if (q.before && Number.isNaN(Date.parse(q.before))) throw new VoipError('invalid_input');
    const rows = await store.listMessages(ctx, inst.id, { contact: q.contact, before: q.before, q: q.q?.trim() || undefined, limit: q.limit });
    return { messages: rows.reverse() }; // ordre chronologique pour le fil de bulles
  }));

  router.get('/:instanceId/calls', {
    schema: { params: idParams, querystring: { type: 'object', properties: { filter: { enum: ['all', 'in', 'out', 'missed'], default: 'all' }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 } } } },
  }, run(async (inst, req) => ({ calls: await store.listCalls(ctx, inst.id, { filter: req.query.filter, limit: req.query.limit }) })));

  router.post('/:instanceId/refresh', { schema: { params: idParams }, ...act }, async (req) => {
    const inst = await getInstance(req.params.instanceId);
    if (!inst.enabled) throw Object.assign(new Error('disabled'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Envoi de SMS (unitaire ou groupé) ───────────────────────────────────────────────────────
  router.post('/:instanceId/sms/send', {
    schema: { params: idParams, body: { type: 'object', required: ['destinations', 'message'], additionalProperties: false, properties: {
      did: str(20), destinations: { type: 'array', minItems: 1, maxItems: S.MAX_RECIPIENTS, items: str(20) }, message: { type: 'string', minLength: 1, maxLength: S.MAX_MESSAGE * 2 },
    } } }, ...act,
  }, run(async (inst, req) => sendSms(apiOf(inst), ctx, inst, req.body, { userId: userOf(req) })));

  // ── Routage d'un DID ────────────────────────────────────────────────────────────────────────
  router.post('/:instanceId/did/routing', {
    schema: { params: idParams, body: { type: 'object', required: ['did', 'routing'], additionalProperties: false, properties: {
      did: str(20), routing: { type: 'object', required: ['type'], additionalProperties: false, properties: { type: str(12), value: str(64), phoneNumber: str(20) } },
    } } }, ...act,
  }, run(async (inst, req) => setRouting(apiOf(inst), ctx, inst, req.body, { userId: userOf(req) })));

  // ── Messagerie vocale ───────────────────────────────────────────────────────────────────────
  const mailbox = { type: 'string', pattern: '^[0-9]{1,10}$' };
  const folder = { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,40}$' };
  router.get('/:instanceId/voicemails', { schema: { params: idParams } }, run(async (inst) => {
    const r = await apiOf(inst).call('getVoicemails');
    return { voicemails: (r.voicemails ?? []).slice(0, 50).map((v) => ({ mailbox: String(v.mailbox ?? '').replace(/\D/g, '').slice(0, 10), name: String(v.name ?? '').slice(0, 80), email: undefined })) };
  }));
  router.get('/:instanceId/voicemails/:mailbox/messages', {
    schema: { params: { ...idParams, required: ['instanceId', 'mailbox'], properties: { instanceId: str(64), mailbox } }, querystring: { type: 'object', properties: { folder } } },
  }, run(async (inst, req) => {
    const r = await apiOf(inst).call('getVoicemailMessages', { mailbox: req.params.mailbox, ...(req.query.folder ? { folder: req.query.folder } : {}) });
    return { messages: (r.messages ?? []).slice(0, 100).map((m) => ({
      num: Number(m.message_num ?? m.num) || 0, folder: String(m.folder ?? req.query.folder ?? 'INBOX').slice(0, 40), callerid: String(m.callerid ?? '').slice(0, 80),
      date: String(m.date ?? '').slice(0, 30), duration: String(m.duration ?? '').slice(0, 12), urgent: String(m.urgent) === 'yes',
    })) };
  }));
  router.get('/:instanceId/voicemails/:mailbox/messages/:num/file', {
    schema: { params: { type: 'object', required: ['instanceId', 'mailbox', 'num'], properties: { instanceId: str(64), mailbox, num: { type: 'string', pattern: '^[0-9]{1,6}$' } } }, querystring: { type: 'object', properties: { folder } } },
  }, run(async (inst, req) => {
    const r = await apiOf(inst, { timeoutMs: 30_000 }).call('getVoicemailMessageFile', { mailbox: req.params.mailbox, folder: req.query.folder || 'INBOX', message_num: req.params.num });
    const data = r.message?.data ?? r.message?.[0]?.data ?? r.data;
    if (typeof data !== 'string' || !data || data.length > 7_000_000 || !/^[A-Za-z0-9+/=\s]+$/.test(data)) throw new VoipError('PROTOCOL');
    return { mime: 'audio/wav', base64: data.replace(/\s+/g, '') };
  }));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter VoIP.ms avec des identifiants saisis.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', required: ['apiUsername'], additionalProperties: false, properties: { instanceId: str(64), apiUsername: str(254), apiPassword: str(512) } } },
  }, async (req) => {
    const cfg = { apiUsername: req.body.apiUsername, apiPassword: req.body.apiPassword };
    try {
      if (!cfg.apiPassword || cfg.apiPassword === MASK) { // vide/masqué : on réutilise le secret de l'instance stockée
        if (!req.body.instanceId) return { ok: false, error: 'AUTH' };
        const stored = await getInstance(req.body.instanceId);
        // Le secret stocké ne part jamais avec un autre identifiant que celui enregistré.
        if (String(stored.config.apiUsername ?? '').trim().toLowerCase() !== cfg.apiUsername.trim().toLowerCase()) return { ok: false, error: 'password_required' };
        cfg.apiPassword = stored.config.apiPassword;
      }
      const api = createClient(cfg, ctx, { key: `test:${req.body.instanceId ?? cfg.apiUsername}`, timeoutMs: 10_000 });
      const bal = await api.call('getBalance');
      const dids = await api.call('getDIDsInfo');
      const list = (dids.dids ?? []).map(parseDid);
      return { ok: true, balance: Number.parseFloat(bal.balance?.current_balance) || 0, didCount: list.length, smsDidCount: list.filter((d) => d.smsEnabled).length };
    } catch (e) {
      if (e?.code === 'ip_not_enabled') return { ok: false, error: 'ip_not_enabled', ip: await lookupPublicIp(ctx) };
      return { ok: false, error: e instanceof VoipError ? e.code : 'error' };
    }
  });

  // ── Webhook entrant « SMS URL Callback » (public, secret en query) ───────────────────────────
  // Le contenu de l'appel n'est JAMAIS utilisé : il déclenche seulement une synchronisation depuis l'API VoIP.ms.
  try { router.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 8192 }, (_req, _body, done) => done(null, {})); } catch { /* déjà présent */ }
  const hook = async (req, reply) => {
    const notFound = () => reply.code(404).send({ error: 'not_found' });
    let inst;
    try { inst = await getInstance(req.params.instanceId); } catch { return notFound(); }
    const secret = typeof inst.config?.webhookToken === 'string' ? inst.config.webhookToken : '';
    const given = req.query?.token ?? req.headers['x-webhook-token'];
    if (!inst.enabled || !secret || secret === MASK || typeof given !== 'string' || !timingSafeEqual(digest(secret), digest(given))) return notFound();
    const st = stateOf(inst.id);
    if (Date.now() - st.hookAt > 3000) { // coalesce les rafales
      st.hookAt = Date.now();
      pollSms(inst, ctx).catch((e) => ctx.logger?.warn?.({ err: e.code ?? 'error' }, 'voip-ms: webhook sync échouée'));
    }
    return reply.type('text/plain').send('ok');
  };
  const hookOpts = { logLevel: 'silent', config: { rateLimit: { max: 30, timeWindow: '1 minute' } }, schema: { params: idParams } };
  router.get('/webhook/:instanceId/sms', hookOpts, hook);
  router.post('/webhook/:instanceId/sms', hookOpts, hook);
}
