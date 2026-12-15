import { providerOf, LlmError } from './providers/index.js';
import { specialistOfTool, GENERAL } from './specialists.js';

// Étape 1 du pipeline : un modèle léger choisit un spécialiste et au plus MAX_ROUTED_TOOLS outils parmi un catalogue compact.
// La sortie du routeur n'est jamais une autorité : elle est intersectée avec le catalogue déjà filtré (RBAC, politique, mode).
export const MAX_ROUTED_TOOLS = 8;
export const BASE_TOOLS = Object.freeze(['ologicos_list_instances', 'ologicos_list_modules', 'ologicos_get_instance_status', 'ologicos_get_recent_events']);
const DESC_MAX = 90;
const HISTORY_TURNS = 2;

const short = (s) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  const first = t.split(/(?<=[.!?])\s/)[0] ?? t;
  return (first.length > DESC_MAX ? `${first.slice(0, DESC_MAX - 1)}…` : first);
};

/** Index compact : spécialistes actifs + « nom — description courte » des outils autorisés, groupés par spécialiste. */
export function buildRoutingCatalog(tools, specialists) {
  const active = specialists.filter((s) => s.enabled);
  const groups = new Map(active.map((s) => [s.id, []]));
  for (const t of tools.values()) {
    if (BASE_TOOLS.includes(t.name)) continue; // toujours chargés
    const sid = specialistOfTool(t);
    (groups.get(groups.has(sid) ? sid : GENERAL) ?? groups.get(GENERAL)).push(`${t.name} — ${short(t.description)}${t.readOnly ? '' : ' [modifies]'}`);
  }
  const specs = active.map((s) => `- ${s.id}`).join('\n');
  const index = active.map((s) => `## ${s.id}\n${(groups.get(s.id) ?? []).join('\n') || '(none)'}`).join('\n');
  return { text: `Specialists:\n${specs}\n\nTools:\n${index}`, total: tools.size };
}

const SYSTEM = (catalogText, max) => [
  'You are the intent router of an infrastructure assistant. You do NOT answer the user.',
  `Pick the single best specialist and at most ${max} tools (only names listed below) needed to answer the request. A request may cross two domains: then pick tools from both.`,
  'Core discovery tools (instances, modules, status, events) are always loaded: do not list them.',
  'Reply with ONE JSON object and nothing else: {"specialist":"<id>","tools":["<tool_name>"],"reasoning":"<one short sentence>","confidence":<0..1>}',
  '', catalogText,
].join('\n');

/** Extrait le premier objet JSON équilibré d'un texte (tolère balises ```json et bavardage). */
export function parseRoutingJson(text) {
  const s = String(text ?? '');
  for (let start = s.indexOf('{'); start !== -1; start = s.indexOf('{', start + 1)) {
    let depth = 0; let inStr = false; let esc = false;
    for (let i = start; i < s.length; i += 1) {
      const c = s[i];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{') depth += 1;
      else if (c === '}') { depth -= 1; if (depth === 0) { try { const v = JSON.parse(s.slice(start, i + 1)); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch { /* essai suivant */ } break; } }
    }
  }
  return null;
}

/** Intersection stricte avec la liste blanche ; retourne { specialistId, toolNames, reasoning, confidence } ou { error }. */
export function validateRouting(raw, { tools, specialists, minConfidence = 0 }) {
  if (!raw) return { error: 'INTENT_INVALID_JSON' };
  const spec = specialists.find((s) => s.enabled && s.id === raw.specialist);
  if (!spec) return { error: 'INTENT_UNKNOWN_SPECIALIST' };
  const conf = Number(raw.confidence);
  const confidence = Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0;
  if (confidence < minConfidence) return { error: 'INTENT_LOW_CONFIDENCE' };
  const asked = Array.isArray(raw.tools) ? raw.tools.filter((x) => typeof x === 'string') : [];
  const toolNames = [...new Set(asked)].filter((n) => tools.has(n) && !BASE_TOOLS.includes(n)).slice(0, MAX_ROUTED_TOOLS);
  if (!toolNames.length && spec.id !== GENERAL) return { error: 'INTENT_NO_TOOLS' };
  return { specialistId: spec.id, toolNames, confidence, reasoning: typeof raw.reasoning === 'string' ? raw.reasoning.slice(0, 300) : '' };
}

const historyText = (history) => history.filter((m) => m.role === 'user').slice(-HISTORY_TURNS).map((m) => `Previous request: ${String(m.content).slice(0, 300)}`).join('\n');

/**
 * Étape 1. Ne lève jamais (hors annulation par l'appelant) : tout échec devient un repli `general` + outils de base,
 * avec un code générique (jamais le texte du fournisseur).
 */
export async function routeIntent({ ctx, config, userText, history = [], tools, specialists, signal }) {
  const intent = config.intent;
  const catalog = buildRoutingCatalog(tools, specialists);
  const started = Date.now();
  const base = { model: intent.modelName, total: catalog.total };
  const fallback = (reason) => ({ ...base, specialistId: GENERAL, toolNames: [], reasoning: '', confidence: 0, fallback: true, reason, durationMs: Date.now() - started });

  const timeout = AbortSignal.timeout(intent.timeoutMs);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const r = await providerOf(intent.providerType).chat({
      ctx, config: intent, system: SYSTEM(catalog.text, MAX_ROUTED_TOOLS), tools: [], maxTokens: 400, signal: sig,
      messages: [{ role: 'user', content: [historyText(history), `User request: ${userText}`].filter(Boolean).join('\n') }],
    });
    const v = validateRouting(parseRoutingJson(r.text), { tools, specialists, minConfidence: config.routingMinConfidence });
    if (v.error) return fallback(v.error);
    return { ...base, ...v, fallback: false, reason: null, durationMs: Date.now() - started, usage: r.usage };
  } catch (e) {
    if (signal?.aborted) throw e;
    if (timeout.aborted) return fallback('INTENT_TIMEOUT');
    return fallback(e instanceof LlmError ? e.code : 'INTENT_ERROR');
  }
}
