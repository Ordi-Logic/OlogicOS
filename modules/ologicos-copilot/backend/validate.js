// Validation des entrées utilisateur du module (aucune valeur brute n'atteint le LLM ou une URL sans passer ici).
export const MAX_MESSAGE = 8 * 1024;
export const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const TOOL_NAME = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

export const isLang = (l) => l === 'fr' || l === 'en';
export const langOf = (l) => (isLang(l) ? l : 'fr');

export function validateMessage(m) {
  if (typeof m !== 'string') return 'invalid_message';
  const t = m.trim();
  if (!t) return 'empty_message';
  if (Buffer.byteLength(t) > MAX_MESSAGE) return 'message_too_long';
  return null;
}

/** http(s) uniquement, sans identifiants dans l'URL. */
export function validateBaseUrl(u) {
  try {
    const p = new URL(u);
    if (!['http:', 'https:'].includes(p.protocol) || p.username || p.password) return 'invalid_base_url';
    return null;
  } catch { return 'invalid_base_url'; }
}

const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, Number(v))) : d);

/** Configuration d'instance normalisée (le cœur ne persiste pas toujours les valeurs par défaut). */
export function normalizeConfig(config = {}) {
  return {
    providerType: ['ollama', 'openai-compatible', 'anthropic'].includes(config.providerType) ? config.providerType : 'ollama',
    baseUrl: config.baseUrl, apiKey: config.apiKey || undefined, modelName: config.modelName,
    temperature: clamp(config.temperature, 0, 1, 0.2),
    maxToolIterations: Math.round(clamp(config.maxToolIterations, 1, 20, 8)),
    requireApprovalForDangerousTools: config.requireApprovalForDangerousTools !== false,
    systemPromptOverride: typeof config.systemPromptOverride === 'string' ? config.systemPromptOverride.slice(0, 4000) : '',
    ignoreSslErrors: config.ignoreSslErrors === true,
  };
}

export const stringList = (v, max = 200) => Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && x.length <= 80);
