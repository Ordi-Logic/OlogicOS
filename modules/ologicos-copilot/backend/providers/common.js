// Utilitaires partagés des adaptateurs LLM : erreurs à code, appel en flux, parsing NDJSON / SSE.

/** Erreur fournisseur : `code` stable (jamais le texte brut renvoyé par le fournisseur). */
export class LlmError extends Error {
  constructor(code, message = code) { super(message); this.name = 'LlmError'; this.code = code; }
}

export const TIMEOUT_MS = 180_000; // inactivité tolérée (un modèle local peut mettre du temps à charger)
export const MAX_STREAM_BYTES = 20 * 1024 * 1024;

export const trimSlash = (u) => String(u).replace(/\/+$/, '');

/** Statut HTTP + corps d'erreur → code. */
export function httpErrorCode(status, body = '') {
  if (status === 401 || status === 403) return 'AUTH';
  if (status === 429) return 'RATE_LIMIT';
  if (status === 404) return /model/i.test(body) ? 'MODEL_NOT_FOUND' : 'NOT_FOUND';
  if (/does not support tools|tool.{0,20}(not|un)support|tools? (is|are) not supported|function calling/i.test(body)) return 'TOOLS_UNSUPPORTED';
  if (status === 400 || status === 422) return 'BAD_REQUEST';
  return status >= 500 ? 'UPSTREAM' : 'PROTOCOL';
}

/** POST en flux via le connecteur REST ; lève LlmError pour tout échec. */
export async function streamPost(ctx, config, { path, json, headers, auth, signal }) {
  let res;
  try {
    res = await ctx.connectors.rest.stream({
      baseUrl: config.baseUrl, path, method: 'POST', json, headers, auth,
      insecure: config.ignoreSslErrors === true, timeoutMs: TIMEOUT_MS, maxBytes: MAX_STREAM_BYTES, signal,
    });
  } catch (e) {
    throw new LlmError(e.code ?? 'CONNECT');
  }
  if (!res.ok) throw new LlmError(httpErrorCode(res.status, res.errorBody));
  return res;
}

/** GET JSON simple (liste des modèles). Retourne { status, ok, body }. */
export async function getJson(ctx, config, path, { headers, auth, timeoutMs = 15_000 } = {}) {
  try {
    const r = await ctx.connectors.rest.request({
      baseUrl: config.baseUrl, path, headers, auth, insecure: config.ignoreSslErrors === true, timeoutMs, maxBytes: 2 * 1024 * 1024,
    });
    return { status: r.status, ok: r.ok, body: r.body };
  } catch (e) {
    throw new LlmError(e.code ?? 'CONNECT');
  }
}

const parse = (s) => { try { return JSON.parse(s); } catch { throw new LlmError('PROTOCOL'); } };

/** NDJSON : une valeur JSON par ligne non vide. */
export async function* ndjson(lines) {
  for await (const l of lines) { if (l.trim()) yield parse(l); }
}

/** SSE : valeurs JSON des lignes `data:` ; `[DONE]` termine ; commentaires et `event:` ignorés. */
export async function* sseData(lines) {
  for await (const l of lines) {
    if (!l.startsWith('data:')) continue;
    const d = l.slice(5).trim();
    if (!d) continue;
    if (d === '[DONE]') return;
    yield parse(d);
  }
}

/** Arguments d'appel d'outil reçus en JSON texte → objet ({ args, error }). */
export function parseArgs(s) {
  if (s === undefined || s === null || s === '') return { args: {} };
  if (typeof s === 'object') return { args: s };
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? { args: v } : { args: {}, error: true };
  } catch { return { args: {}, error: true }; }
}
