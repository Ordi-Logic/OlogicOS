import { randomUUID } from 'node:crypto';

const DEFAULT_TTL_MS = 10 * 60_000;
const TYPES = new Set(['text', 'number', 'boolean', 'choice', 'multichoice', 'instance', 'storage']);
/** Types dont la liste est construite par le serveur (droits de l'utilisateur appliqués) : le modèle ne donne que des filtres. */
export const LIST_TYPES = ['instance', 'storage'];
const MAX_LISTED = 100;
const ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const wanted = (v) => (Array.isArray(v) && v.length ? new Set(v.map((x) => clean(x, 200).toLowerCase())) : null);
const has = (set, ...values) => !set || values.some((v) => set.has(String(v ?? '').toLowerCase()));

/** `instance` : filtres `modules`, `instanceIds` (id ou nom), `tags`. `storage` : `kinds`, `types`, `write`. Filtres cumulés. */
function listOptions(type, filter, lists) {
  const f = filter && typeof filter === 'object' ? filter : {};
  if (type === 'instance') {
    const modules = wanted(f.modules); const ids = wanted(f.instanceIds); const tags = wanted(f.tags);
    return (lists.instance ?? []).filter((i) => i.enabled !== false && has(modules, i.moduleId) && has(ids, i.instanceId, i.name) && has(tags, ...(i.tags ?? [])))
      .map((i) => ({ value: i.instanceId, label: i.name, hint: [i.moduleId, i.hostname ?? i.target?.host].filter(Boolean).join(' · ') }));
  }
  const kinds = wanted(f.kinds); const types = wanted(f.types);
  return (lists.storage ?? []).filter((s) => has(kinds, s.kind) && has(types, s.type) && (f.write !== true || s.access === 'write'))
    .map((s) => ({ value: s.ref, label: s.name, hint: s.type }));
}

/** Formulaire demandé par le modèle → { title, fields } normalisé, ou { problem } (message destiné au modèle). */
export function normalizeForm(args, lists = {}) {
  const title = clean(args?.title, 200);
  if (!title) return { problem: '`title` is required.' };
  const raw = args?.fields;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 8) return { problem: '`fields` must contain 1 to 8 fields.' };
  const fields = []; const seen = new Set();
  for (const f of raw) {
    const id = clean(f?.id, 40);
    if (!ID.test(id) || seen.has(id)) return { problem: 'Each field needs a unique `id` (letters, digits, _ or -, starting with a letter).' };
    seen.add(id);
    const type = f.type ?? 'text';
    if (!TYPES.has(type)) return { problem: `Unsupported field type for "${id}". Use: ${[...TYPES].join(', ')}.` };
    const label = clean(f.label, 300) || id;
    const out = { id, label, type, required: f.required !== false };
    if (type === 'choice' || type === 'multichoice') {
      const options = [...new Set((Array.isArray(f.options) ? f.options : []).map((o) => clean(o, 200)).filter(Boolean))];
      if (options.length < 2 || options.length > 20) return { problem: `Field "${id}" needs 2 to 20 distinct string \`options\`.` };
      out.options = options;
    }
    if (LIST_TYPES.includes(type)) {
      const items = listOptions(type, f.filter, lists).slice(0, MAX_LISTED);
      if (!items.length) return { problem: `Field "${id}": no ${type} available to this user matches the filter${type === 'storage' ? ' (an administrator may have to open AI access to the storage)' : ''}. Widen the filter or tell the user.` };
      out.items = items;
      out.multiple = f.multiple === true;
    }
    fields.push(out);
  }
  return { title, fields };
}

/** Réponses du client validées contre les champs conservés côté serveur ; null si invalides. Clés inconnues ignorées. */
export function validateAnswers(fields, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  for (const f of fields) {
    const v = Object.hasOwn(input, f.id) ? input[f.id] : undefined;
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
    if (empty) { if (f.required && f.type !== 'boolean') return null; continue; }
    const ok = f.type === 'text' ? typeof v === 'string' && v.length <= 4000 && (!f.required || !!v.trim())
      : f.type === 'number' ? typeof v === 'number' && Number.isFinite(v)
      : f.type === 'boolean' ? typeof v === 'boolean'
      : f.type === 'choice' ? f.options.includes(v)
      : LIST_TYPES.includes(f.type) && !f.multiple ? f.items.some((i) => i.value === v)
      : Array.isArray(v) && new Set(v).size === v.length && v.every((x) => (f.items ? f.items.some((i) => i.value === x) : f.options.includes(x)));
    if (!ok) return null;
    out[f.id] = v;
  }
  return out;
}

/** Questions en attente : la boucle de l'agent `await` ask(), l'utilisateur résout via answer(). Mémoire uniquement. */
export function createQuestions({ ttlMs = Number(process.env.OLOGICOS_COPILOT_QUESTION_TTL_MS) || DEFAULT_TTL_MS } = {}) {
  const pending = new Map();

  function settle(id, result) {
    const p = pending.get(id);
    if (!p) return false;
    pending.delete(id);
    clearTimeout(p.timer);
    p.emit('question-resolved', { questionId: id, status: result.status });
    p.resolve(result);
    return true;
  }

  return {
    /** → Promise<{ status: 'answered'|'skipped'|'expired'|'cancelled', answers? }> */
    ask({ runId, conversationId, userId, callId, title, fields, emit }) {
      const id = randomUUID();
      const event = { questionId: id, callId, title, fields, expiresAt: new Date(Date.now() + ttlMs).toISOString() };
      return new Promise((resolve) => {
        const timer = setTimeout(() => settle(id, { status: 'expired' }), ttlMs);
        timer.unref?.();
        pending.set(id, { resolve, timer, runId, conversationId, userId, emit, event });
        emit('question-required', event);
      });
    },
    /** false : inconnue ou d'un autre utilisateur ; 'invalid' : réponses refusées (la question reste ouverte). */
    answer(id, user, { answers = null, skip = false } = {}) {
      const p = pending.get(id);
      if (!p || p.userId !== user.id) return false;
      if (skip) return settle(id, { status: 'skipped' });
      const valid = validateAnswers(p.event.fields, answers);
      if (!valid) return 'invalid';
      // Noms des instances / stockages choisis : le modèle n'a reçu aucune liste, les ids seuls ne lui diraient rien.
      const selected = Object.fromEntries(p.event.fields.filter((f) => f.items && valid[f.id] !== undefined)
        .map((f) => [f.id, [valid[f.id]].flat().map((v) => ({ id: v, name: f.items.find((i) => i.value === v).label }))]));
      return settle(id, { status: 'answered', answers: valid, ...(Object.keys(selected).length ? { selected } : {}) });
    },
    pendingFor: (conversationId) => [...pending.values()].filter((p) => p.conversationId === conversationId).map((p) => p.event),
    cancelRun(runId) { for (const [id, p] of [...pending]) if (p.runId === runId) settle(id, { status: 'cancelled' }); },
  };
}
