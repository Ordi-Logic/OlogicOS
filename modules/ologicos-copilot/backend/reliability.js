// Garde-fous déterministes de la boucle d'exécution : vérification après action, échecs passés sous silence, appels répétés,
// nouveaux essais du modèle. Aucun nom de module métier.
import { conditionMet, normalizeCondition } from './followups.js';

export const MAX_CONSECUTIVE_FAILURES = 3;
const TRANSIENT = new Set(['RATE_LIMIT', 'UPSTREAM', 'CONNECT']);
const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/** JSON à clés triées : identité d'un appel quel que soit l'ordre des arguments. */
export const callKey = (name, args) => `${name} ${JSON.stringify(args ?? {}, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x))}`;

const FAILURE_WORDS = /(échec|échou|erreur|refus|rejet|impossible|n['’]a pas|n['’]ont pas|pas pu|pas été|non effectu|annul|introuvable|indisponible|fail|error|reject|denied|could ?n[o']t|unable|was not|were not|did ?n[o']t|cancel|not found|unavailable)/i;
/** La réponse reconnaît-elle un problème ? Volontairement large : on ne relance que sur un silence manifeste. */
export const admitsFailure = (text) => FAILURE_WORDS.test(String(text ?? ''));
export const failureNotice = (list) => `[SYSTEM NOTICE: these actions did NOT succeed: ${list.join(', ')}. Your answer did not say so. Correct it now: state what failed and what remains to be done. Do not claim success.]`;

/** `{instanceId}`, `{args.<nom>}` et `{result.<nom>}` remplacés par les valeurs de l'appel ; null si une référence est absente. */
function fill(template, args, result) {
  let missing = false;
  const one = (v) => {
    if (typeof v === 'string') {
      const whole = /^\{(instanceId|(?:args|result)\.[A-Za-z0-9_]+)\}$/.exec(v);
      const get = (ref) => { const [from, key] = ref.split('.'); const x = key === undefined ? args.instanceId : (from === 'result' ? result : args)?.[key]; if (x === undefined || x === null || x === '') missing = true; return x; };
      return whole ? get(whole[1]) : v.replace(/\{(instanceId|(?:args|result)\.[A-Za-z0-9_]+)\}/g, (_, ref) => String(get(ref)));
    }
    if (Array.isArray(v)) return v.map(one);
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, one(x)])) : v;
  };
  const out = one(template);
  return missing ? null : out;
}

/**
 * Relit l'état après une action, d'après la déclaration `verify: [{ when, tool, args, condition }]` de l'outil (manifeste).
 * `read(tool, args)` exécute un outil en lecture seule. Retourne null si rien n'est vérifiable.
 */
export async function verifyAction({ def, args, result, allowed, read, attempts = 3, delaySec = 3, signal }) {
  // Première variante dont `when` correspond aux arguments de l'appel.
  const spec = def?.verify?.find((v) => Object.entries(v.when ?? {}).every(([k, x]) => args[k] === x));
  if (!spec || !allowed.get(spec.tool)?.readOnly) return null;
  const checkArgs = fill(spec.args ?? { instanceId: '{instanceId}' }, args, result);
  const raw = fill(spec.condition ?? { op: 'succeeds' }, args, result);
  const condition = raw && normalizeCondition(raw);
  if (!checkArgs || !condition) return null;
  for (let i = 0; i < attempts; i += 1) {
    if (i) await sleep(delaySec * 1000, signal);
    if (signal?.aborted) break;
    let r;
    try { r = await read(spec.tool, checkArgs); } catch { r = { isError: true }; }
    if (r.found !== false && !r.isError && conditionMet(condition, r.value)) return { ok: true, tool: spec.tool, ...(spec.background ? { background: true, state: r.value } : {}) };
  }
  return { ok: false, tool: spec.tool, args: checkArgs, condition, ...(spec.background ? { background: true } : {}) };
}

/**
 * `verifyAction` pour chaque instance visée (lot `instanceIds` : chacune avec SON résultat ; les appels en échec sont ignorés).
 * → [{ instanceId, ok, tool, … }] des seules instances vérifiables.
 */
export async function verifyInstances({ args, result, ...rest }) {
  const out = [];
  for (const instanceId of Array.isArray(args.instanceIds) ? args.instanceIds : [args.instanceId]) {
    const own = result?.results?.find((x) => x.instanceId === instanceId);
    if (own?.ok === false) continue;
    const one = await verifyAction({ ...rest, args: { ...args, instanceId }, result: own ? own.value : result });
    if (one) out.push({ ...one, instanceId });
  }
  return out;
}

/**
 * Appel du modèle avec nouveaux essais sur erreur passagère, puis modèle de secours. Rien n'est rejoué dès qu'un texte a été
 * diffusé à l'utilisateur (`streamed()`).
 */
export async function chatWithRetry({ provider, config, request, streamed, signal, onRetry = () => {}, delays }) {
  const base = Number(process.env.OLOGICOS_COPILOT_RETRY_MS ?? 1000);
  const waits = delays ?? [base, base * 3];
  let current = config;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return { result: await provider.chat({ ...request, config: current, signal }), config: current };
    } catch (e) {
      if (signal?.aborted || streamed()) throw e;
      if (TRANSIENT.has(e.code) && attempt < waits.length) {
        onRetry({ code: e.code, attempt: attempt + 1 });
        await sleep(waits[attempt], signal);
        if (signal?.aborted) throw e;
        continue;
      }
      const fallback = current.fallbackModelName;
      if (fallback && fallback !== current.modelName && (TRANSIENT.has(e.code) || e.code === 'MODEL_NOT_FOUND')) {
        onRetry({ code: e.code, model: fallback });
        current = { ...current, modelName: fallback };
        attempt = waits.length - 1;
        continue;
      }
      throw e;
    }
  }
}
