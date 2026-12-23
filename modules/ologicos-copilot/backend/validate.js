import { DEFAULT_OLLAMA_CONTEXT } from './context.js';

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

const PROVIDERS = ['ollama', 'openai-compatible', 'anthropic'];
const providerOr = (v, d) => (PROVIDERS.includes(v) ? v : d);

/** Configuration d'instance normalisée (le cœur ne persiste pas toujours les valeurs par défaut). */
export function normalizeConfig(config = {}) {
  const main = {
    providerType: providerOr(config.providerType, 'ollama'),
    baseUrl: config.baseUrl, apiKey: config.apiKey || undefined, modelName: config.modelName,
    temperature: clamp(config.temperature, 0, 1, 0.2),
    fallbackModelName: typeof config.fallbackModelName === 'string' ? config.fallbackModelName.trim().slice(0, 200) || null : null,
    ignoreSslErrors: config.ignoreSslErrors === true,
    contextWindow: null,
  };
  // Ollama applique une fenêtre très courte par défaut et tronque en silence : toujours la fixer. Ailleurs, facultative.
  main.contextWindow = config.contextWindow === undefined || config.contextWindow === null || config.contextWindow === ''
    ? (main.providerType === 'ollama' ? DEFAULT_OLLAMA_CONTEXT : null)
    : Math.round(clamp(config.contextWindow, 2048, 2_000_000, DEFAULT_OLLAMA_CONTEXT));
  const intentSameAsMain = config.intentSameAsMain !== false;
  const sameHost = !config.intentBaseUrl || config.intentBaseUrl === config.baseUrl;
  // Étape 1 (routeur) : « même modèle » par défaut ; sinon profil dédié. La clé du modèle principal n'est réutilisée que pour le même hôte.
  const intent = intentSameAsMain ? { ...main, temperature: Math.min(main.temperature, 0.1) } : {
    providerType: providerOr(config.intentProviderType, main.providerType),
    baseUrl: config.intentBaseUrl || main.baseUrl,
    apiKey: config.intentApiKey || (sameHost ? main.apiKey : undefined),
    modelName: config.intentModelName || main.modelName,
    temperature: clamp(config.intentTemperature, 0, 0.1, 0),
    ignoreSslErrors: main.ignoreSslErrors,
    contextWindow: main.contextWindow,
  };
  intent.timeoutMs = Math.round(clamp(config.intentTimeoutSec, 3, 120, 30)) * 1000;
  return {
    ...main,
    maxToolIterations: Math.round(clamp(config.maxToolIterations, 1, 20, 8)),
    requireApprovalForDangerousTools: config.requireApprovalForDangerousTools !== false,
    systemPromptOverride: typeof config.systemPromptOverride === 'string' ? config.systemPromptOverride.slice(0, 4000) : '',
    routerPrompt: typeof config.routerPrompt === 'string' ? config.routerPrompt.slice(0, 2000) : '',
    routingEnabled: config.routingEnabled !== false,
    routingMinConfidence: clamp(config.routingMinConfidence, 0, 1, 0.3),
    showPipelineDefault: config.showPipelineDefault === true,
    workflowId: typeof config.workflowId === 'string' && ID.test(config.workflowId) ? config.workflowId : null,
    intentSameAsMain, intent,
  };
}

export const stringList = (v, max = 200) => Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && x.length <= 80);

/** Champs du routeur d'intention, désormais globaux au module (onglet « Routeur » de l'éditeur de workflow). */
export const ROUTER_KEYS = ['routingEnabled', 'routingMinConfidence', 'intentSameAsMain', 'intentProviderType', 'intentBaseUrl', 'intentApiKey', 'intentModelName', 'intentTemperature', 'intentTimeoutSec', 'routerPrompt'];

/** Valide le corps de PUT /router ; retourne { config } normalisé ou { error }. */
export function validateRouterSettings(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'invalid_router' };
  const c = {};
  if (b.routingEnabled !== undefined) { if (typeof b.routingEnabled !== 'boolean') return { error: 'invalid_router' }; c.routingEnabled = b.routingEnabled; }
  if (b.intentSameAsMain !== undefined) { if (typeof b.intentSameAsMain !== 'boolean') return { error: 'invalid_router' }; c.intentSameAsMain = b.intentSameAsMain; }
  if (b.routingMinConfidence !== undefined) c.routingMinConfidence = clamp(b.routingMinConfidence, 0, 1, 0.3);
  if (b.intentTemperature !== undefined) c.intentTemperature = clamp(b.intentTemperature, 0, 0.1, 0);
  if (b.intentTimeoutSec !== undefined) c.intentTimeoutSec = Math.round(clamp(b.intentTimeoutSec, 3, 120, 30));
  if (b.intentProviderType) { if (!PROVIDERS.includes(b.intentProviderType)) return { error: 'invalid_router' }; c.intentProviderType = b.intentProviderType; }
  for (const k of ['intentBaseUrl', 'intentModelName']) if (b[k] !== undefined) { if (typeof b[k] !== 'string' || b[k].length > 300) return { error: 'invalid_router' }; c[k] = b[k].trim(); }
  if (c.intentBaseUrl && validateBaseUrl(c.intentBaseUrl)) return { error: 'invalid_base_url' };
  if (b.intentApiKey !== undefined) { if (typeof b.intentApiKey !== 'string' || b.intentApiKey.length > 500) return { error: 'invalid_router' }; c.intentApiKey = b.intentApiKey; }
  if (b.routerPrompt !== undefined) { if (typeof b.routerPrompt !== 'string' || b.routerPrompt.length > 2000) return { error: 'invalid_router' }; c.routerPrompt = b.routerPrompt.trim(); }
  return { config: c };
}
