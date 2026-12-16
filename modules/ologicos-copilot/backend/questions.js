import { randomUUID } from 'node:crypto';

const DEFAULT_TTL_MS = 10 * 60_000;
const TYPES = new Set(['text', 'number', 'boolean', 'choice', 'multichoice']);
const ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Formulaire demandé par le modèle → { title, fields } normalisé, ou { problem } (message destiné au modèle). */
export function normalizeForm(args) {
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
      : Array.isArray(v) && v.every((x) => f.options.includes(x)) && new Set(v).size === v.length;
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
      return settle(id, { status: 'answered', answers: valid });
    },
    pendingFor: (conversationId) => [...pending.values()].filter((p) => p.conversationId === conversationId).map((p) => p.event),
    cancelRun(runId) { for (const [id, p] of [...pending]) if (p.runId === runId) settle(id, { status: 'cancelled' }); },
  };
}
