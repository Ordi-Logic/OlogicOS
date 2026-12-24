// Maîtrise du contexte envoyé au modèle : estimation grossière des tokens, éviction d'outils puis d'historique, trace des outils passés.
import { boundedJson } from './redact.js';
import { RESULT_MAX } from './compact.js';

export const DEFAULT_OLLAMA_CONTEXT = 32_768;
const CHARS_PER_TOKEN = 3.5;
const TRACE_MAX = 12;
const ARGS_MAX = 160;

export const estimateTokens = (v) => Math.ceil((typeof v === 'string' ? v : JSON.stringify(v ?? '')).length / CHARS_PER_TOKEN);

/** Place réservée à la réponse : un quart de la fenêtre, plafonné à 4096 tokens. */
export const replyReserve = (contextWindow) => Math.min(4096, Math.ceil(contextWindow / 4));

/**
 * Ramène la requête dans la fenêtre `contextWindow` (absente : aucune limite). Retire d'abord les outils `droppable`
 * (dans l'ordre fourni : les moins utiles en tête), puis les plus anciens messages d'historique. Mutation de `active` et `history`.
 * @returns {{ droppedTools: string[], droppedMessages: number, estimated: number }}
 */
export function fitContext({ contextWindow, system, active, history, userText, droppable = [], schemaOf = (t) => t }) {
  const out = { droppedTools: [], droppedMessages: 0, estimated: 0 };
  const costs = new Map([...active].map(([n, t]) => [n, estimateTokens(schemaOf(t))]));
  let total = estimateTokens(system) + estimateTokens(userText) + history.reduce((a, m) => a + estimateTokens(m.content), 0) + [...costs.values()].reduce((a, b) => a + b, 0);
  out.estimated = total;
  if (!contextWindow) return out;
  const budget = contextWindow - replyReserve(contextWindow);
  for (const name of droppable) {
    if (total <= budget) break;
    if (!active.has(name)) continue;
    total -= costs.get(name); active.delete(name); out.droppedTools.push(name);
  }
  while (total > budget && history.length > 2) {
    total -= estimateTokens(history.shift().content);
    out.droppedMessages += 1;
  }
  out.estimated = total;
  return out;
}

const LOOP_TRIGGER = 0.8; // au-delà de cette part du budget, on allège…
const LOOP_TARGET = 0.6; // …jusqu'à celle-ci, d'un coup : le cache de préfixe n'est pas cassé à chaque tour
const MIN_RESULT_CHARS = 600;

/** Place disponible (tokens) pour prompt, outils et messages ; Infinity sans fenêtre déclarée. */
export const inputBudget = (contextWindow) => (contextWindow ? contextWindow - replyReserve(contextWindow) : Infinity);

const messageCost = (m) => estimateTokens(m.content ?? '') + (m.toolCalls?.length ? estimateTokens(m.toolCalls.map((t) => [t.name, t.args])) : 0);

/** Taille estimée d'une requête complète. */
export const requestCost = ({ system, messages, active, schemaOf = (t) => t }) => estimateTokens(system)
  + messages.reduce((a, m) => a + messageCost(m), 0) + [...active.values()].reduce((a, t) => a + estimateTokens(schemaOf(t)), 0);

/** Un ajout de `tokens` reste-t-il sous le seuil d'allègement ? */
export const hasRoom = ({ contextWindow, used, tokens }) => used + tokens <= inputBudget(contextWindow) * LOOP_TRIGGER;

/**
 * Allège la requête PENDANT la boucle d'outils, où les résultats s'accumulent. Dans l'ordre : résultats de lecture des tours passés
 * résumés (`digest`), outils `droppable`, plus vieil historique (les `past` premiers messages), et seulement si la requête déborde
 * encore, derniers résultats raccourcis (`shorten`). Échecs et actions n'ont pas de `digest` : jamais résumés.
 * `ratio` recale l'estimation sur les tokens comptés par le fournisseur. Mutation de `messages` et `active`.
 */
export function fitLoop({ contextWindow, system, messages, active, past = 0, droppable = [], schemaOf = (t) => t, ratio = 1 }) {
  const out = { digested: 0, droppedTools: [], droppedMessages: 0, estimated: 0 };
  const budget = inputBudget(contextWindow);
  let total = requestCost({ system, messages, active, schemaOf }) * ratio;
  const done = () => { out.estimated = Math.ceil(total); return out; };
  if (total <= budget * LOOP_TRIGGER) return done();
  const target = budget * LOOP_TARGET;
  const replace = (m, content) => {
    const gain = estimateTokens(m.content) - estimateTokens(content);
    if (gain <= 0) return false;
    m.content = content; total -= gain * ratio;
    return true;
  };
  const lastBatch = messages.findLastIndex((m) => m.role === 'assistant' && m.toolCalls?.length);
  for (const m of messages.slice(0, Math.max(0, lastBatch))) {
    if (total <= target) return done();
    if (m.role !== 'tool' || !m.digest) continue;
    if (replace(m, m.digest)) out.digested += 1;
    delete m.digest; delete m.shorten;
  }
  for (const name of droppable) {
    if (total <= target) return done();
    if (!active.has(name)) continue;
    total -= estimateTokens(schemaOf(active.get(name))) * ratio;
    active.delete(name); out.droppedTools.push(name);
  }
  // Le vieil historique n'est retiré que s'il le faut vraiment ; un échange entier à la fois, jamais une réponse orpheline.
  while (total > budget * LOOP_TRIGGER && past - out.droppedMessages > 2) {
    do {
      total -= messageCost(messages.shift()) * ratio;
      out.droppedMessages += 1;
    } while (past - out.droppedMessages > 0 && messages[0]?.role === 'assistant');
  }
  const recent = messages.filter((m) => m.role === 'tool' && m.shorten).sort((a, b) => b.content.length - a.content.length);
  for (const m of recent) {
    if (total <= budget) break;
    const excess = Math.ceil(((total - budget) / ratio) * CHARS_PER_TOKEN) + 50;
    if (replace(m, m.shorten(Math.max(MIN_RESULT_CHARS, m.content.length - excess)))) out.digested += 1;
  }
  return done();
}

/** Taille maximale d'un résultat : une petite fenêtre ne doit pas être remplie par un seul appel. */
export const resultLimit = (contextWindow) => (contextWindow ? Math.min(RESULT_MAX, Math.max(2000, Math.floor(inputBudget(contextWindow) * CHARS_PER_TOKEN * 0.12))) : RESULT_MAX);

/** Appels d'outils des tours précédents (nom, statut, arguments masqués, jamais les résultats). */
export function toolTrace(messages = []) {
  const calls = messages.flatMap((m) => (m.parts ?? []).filter((p) => p.type === 'tool' && !String(p.name).startsWith('copilot_')));
  return calls.slice(-TRACE_MAX).map((p) => `- ${p.name} ${boundedJson(p.args ?? {}, ARGS_MAX)} → ${p.status}`);
}
