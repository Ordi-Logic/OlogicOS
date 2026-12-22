import { randomUUID, createHash } from 'node:crypto';
import { MASK } from './redact.js';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const copy = (d) => (d ? structuredClone(d) : d);

/** Accès aux collections du module (mod_automation_engine_{rules,runs,state}) — jamais d'autre collection. */
export function createStore(ctx) {
  const rules = () => ctx.db.collection('rules');
  const runs = () => ctx.db.collection('runs');
  const state = () => ctx.db.collection('state');
  return {
    newId: () => randomUUID(),
    async listRules() { return (await rules().find({}).toArray()).sort((a, b) => String(a.name).localeCompare(String(b.name))); },
    async getRule(id) { return copy(await rules().findOne({ _id: String(id) })); },
    async saveRule(rule) {
      const { _id, ...rest } = rule;
      await rules().updateOne({ _id }, { $set: rest }, { upsert: true });
    },
    async deleteRule(id) { await rules().deleteMany({ _id: String(id) }); await state().deleteMany({ _id: String(id) }); },
    async insertRun(run) { await runs().insertOne(copy(run)); },
    async updateRun(id, set) { await runs().updateOne({ _id: id }, { $set: copy(set) }); },
    async getRun(id) { return copy(await runs().findOne({ _id: String(id) })); },
    async listRuns({ ruleId, status, limit = 50 } = {}) {
      const f = {};
      if (ruleId) f.ruleId = String(ruleId);
      if (status) f.status = status;
      return runs().find(f, { sort: { startedAt: -1 }, limit }).toArray();
    },
    async runsSince(since) { return runs().find({ startedAt: { $gte: since } }, { projection: { status: 1, startedAt: 1, ruleId: 1, ruleName: 1, dryRun: 1 } }).toArray(); },
    async markInterrupted() {
      const r = await runs().updateMany({ status: 'running' }, { $set: { status: 'interrupted', finishedAt: new Date() } });
      return r?.modifiedCount ?? 0;
    },
    async purgeRuns(before) { await runs().deleteMany({ startedAt: { $lt: before } }); },
    async getState(id) { return copy(await state().findOne({ _id: String(id) })); },
    async saveState(id, st) { await state().updateOne({ _id: String(id) }, { $set: st }, { upsert: true }); },
    async allStates() { return state().find({}).toArray(); },
  };
}

// ── Secrets des actions http_webhook (URL, en-têtes) : chiffrés au repos, masqués en lecture ──
const aad = (ruleId, stepId) => `rule:${ruleId}:${stepId}`;
const eachStep = (actions, fn) => { for (const a of actions ?? []) { if (a.type === 'parallel') eachStep(a.steps, fn); else fn(a); } };

/** Entrée API → remplace `********` par la valeur déjà stockée (ouverte) ; sinon laisse tel quel. */
export function mergeMasked(input, prevOpen) {
  const prev = new Map();
  eachStep(prevOpen?.actions, (a) => { if (a.type === 'http_webhook') prev.set(a.stepId, a); });
  const fix = (a) => {
    if (!a || typeof a !== 'object') return a;
    if (a.type === 'parallel') return { ...a, steps: Array.isArray(a.steps) ? a.steps.map(fix) : a.steps };
    if (a.type !== 'http_webhook') return a;
    const old = prev.get(a.stepId);
    const out = { ...a };
    if (a.url === MASK) out.url = old?.url ?? MASK;
    if (a.headers && typeof a.headers === 'object') out.headers = Object.fromEntries(Object.entries(a.headers).map(([k, v]) => [k, v === MASK ? (old?.headers?.[k] ?? MASK) : v]));
    return out;
  };
  return { ...input, actions: Array.isArray(input?.actions) ? input.actions.map(fix) : input?.actions };
}

/** Règle validée → document stocké (secrets chiffrés). */
export function seal(ctx, rule) {
  const sealStep = (a) => {
    if (a.type === 'parallel') return { ...a, steps: a.steps.map(sealStep) };
    if (a.type !== 'http_webhook') return a;
    const { url, headers, ...rest } = a;
    let host = ''; try { host = new URL(url).host; } catch { /* validé en amont */ }
    return { ...rest, host, headerNames: Object.keys(headers ?? {}), sealed: ctx.crypto.encrypt(JSON.stringify({ url, headers }), aad(rule._id, a.stepId)) };
  };
  return { ...rule, actions: rule.actions.map(sealStep) };
}

/** Document stocké → règle utilisable par le moteur (secrets déchiffrés, mémoire seulement). */
export function open(ctx, doc) {
  const openStep = (a) => {
    if (a.type === 'parallel') return { ...a, steps: a.steps.map(openStep) };
    if (a.type !== 'http_webhook') return a;
    const { sealed, host, headerNames, ...rest } = a;
    return { ...rest, ...JSON.parse(ctx.crypto.decrypt(sealed, aad(doc._id, a.stepId))) };
  };
  return { ...doc, actions: doc.actions.map(openStep) };
}

/** Vue publique : jamais de secret, jeton de webhook réduit à un indice. */
export function toPublic(doc) {
  const pubStep = (a) => {
    if (a.type === 'parallel') return { ...a, steps: a.steps.map(pubStep) };
    if (a.type !== 'http_webhook') return a;
    const { sealed, headerNames, ...rest } = a;
    return { ...rest, url: MASK, headers: Object.fromEntries((headerNames ?? []).map((k) => [k, MASK])) };
  };
  const { trigger } = doc;
  const { tokenHash, ...tr } = trigger;
  return { ...doc, id: doc._id, trigger: tr, actions: doc.actions.map(pubStep) };
}
