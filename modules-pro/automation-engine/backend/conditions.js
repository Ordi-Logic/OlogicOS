import { resolveString, readPath, TemplateError } from './template.js';

export const OPERATORS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'startsWith', 'endsWith', 'in', 'exists'];

const isNum = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v));

/** Comparaison pure (aucune regex : pas de ReDoS). */
export function compare(op, actual, expected) {
  switch (op) {
    case 'exists': return (actual !== undefined && actual !== null) === (expected !== false && expected !== 'false');
    case 'eq': {
      if (actual === null || actual === undefined) return expected === null || expected === undefined || expected === 'null';
      if (typeof actual === 'object') return false;
      if (typeof actual !== 'boolean' && typeof expected !== 'boolean' && isNum(actual) && isNum(expected)) return Number(actual) === Number(expected);
      return String(actual) === String(expected);
    }
    case 'neq': return !compare('eq', actual, expected);
    case 'gt': return isNum(actual) && isNum(expected) && Number(actual) > Number(expected);
    case 'gte': return isNum(actual) && isNum(expected) && Number(actual) >= Number(expected);
    case 'lt': return isNum(actual) && isNum(expected) && Number(actual) < Number(expected);
    case 'lte': return isNum(actual) && isNum(expected) && Number(actual) <= Number(expected);
    case 'contains':
      if (Array.isArray(actual)) return actual.some((x) => compare('eq', x, expected));
      return typeof actual === 'string' && actual.includes(String(expected));
    case 'startsWith': return typeof actual === 'string' && actual.startsWith(String(expected));
    case 'endsWith': return typeof actual === 'string' && actual.endsWith(String(expected));
    case 'in': {
      const list = Array.isArray(expected) ? expected : String(expected).split(',').map((s) => s.trim());
      return list.some((x) => compare('eq', actual, x));
    }
    default: return false;
  }
}

const toMinutes = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };

/** Plage horaire [from, to[ en heure locale du serveur ; from > to ⇒ passe minuit (22:00 → 06:00). */
export function inTimeWindow(from, to, now = new Date()) {
  const cur = now.getHours() * 60 + now.getMinutes();
  const a = toMinutes(from); const b = toMinutes(to);
  if (a === b) return true;
  return a < b ? cur >= a && cur < b : cur >= a || cur < b;
}

/**
 * Évalue un groupe { operator: 'AND'|'OR', items: [...] }.
 * `callTool(name, args)` → { found, isError, value } (outils en lecture seule seulement : imposé par l'appelant).
 * Retourne { pass, details } ; une condition en erreur vaut `false` (jamais d'exception).
 */
export async function evaluate(group, scope, { now = new Date(), callTool, dryRun = false } = {}) {
  const items = group?.items ?? [];
  if (!items.length) return { pass: true, details: [] };
  const details = [];
  const results = [];
  for (const item of items) {
    let ok = false; let d;
    try {
      if (item.items) { const sub = await evaluate(item, scope, { now, callTool, dryRun }); ok = sub.pass; d = { kind: 'group', pass: ok, details: sub.details }; }
      else if (item.kind === 'time') { ok = inTimeWindow(item.from, item.to, now); d = { kind: 'time', pass: ok, from: item.from, to: item.to }; }
      else if (item.kind === 'payload') {
        const segs = String(item.path).split('.').filter(Boolean);
        const actual = readPath(scope.trigger?.payload, segs);
        const expected = typeof item.value === 'string' && item.value.includes('{{') ? resolveString(item.value, scope, { strict: false }) : item.value;
        ok = compare(item.op, actual, expected);
        d = { kind: 'payload', pass: ok, path: item.path, op: item.op, actual: typeof actual === 'string' ? actual.slice(0, 200) : actual, expected };
      } else if (item.kind === 'mcp') {
        const args = {}; for (const [k, v] of Object.entries(item.arguments ?? {})) args[k] = typeof v === 'string' && v.includes('{{') ? resolveString(v, scope) : v;
        const r = await callTool(item.toolName, { ...args, instanceId: String(resolveString(item.instanceId ?? '', scope)) });
        if (!r.found || r.isError) { d = { kind: 'mcp', pass: false, toolName: item.toolName, error: String(r.message ?? 'TOOL_NOT_FOUND').slice(0, 200) }; }
        else {
          const actual = item.path ? readPath(r.value, String(item.path).split('.').filter(Boolean)) : r.value;
          ok = compare(item.op, actual, item.value);
          d = { kind: 'mcp', pass: ok, toolName: item.toolName, path: item.path, op: item.op, executedRead: true, actual: typeof actual === 'string' ? actual.slice(0, 200) : actual, expected: item.value };
        }
      }
    } catch (e) {
      ok = false; d = { kind: item.kind ?? 'group', pass: false, error: e instanceof TemplateError ? e.code : 'CONDITION_ERROR' };
    }
    details.push(d); results.push(ok);
    // Court-circuit (les conditions `mcp` coûteuses ne sont pas appelées inutilement).
    if (group.operator === 'OR' ? ok : !ok) break;
  }
  return { pass: group.operator === 'OR' ? results.some(Boolean) : results.every(Boolean) && results.length > 0, details };
}
