// Maîtrise du contexte envoyé au modèle : estimation grossière des tokens, éviction d'outils puis d'historique, trace des outils passés.
import { boundedJson } from './redact.js';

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

/** Appels d'outils des tours précédents (nom, statut, arguments masqués, jamais les résultats). */
export function toolTrace(messages = []) {
  const calls = messages.flatMap((m) => (m.parts ?? []).filter((p) => p.type === 'tool' && !String(p.name).startsWith('copilot_')));
  return calls.slice(-TRACE_MAX).map((p) => `- ${p.name} ${boundedJson(p.args ?? {}, ARGS_MAX)} → ${p.status}`);
}
