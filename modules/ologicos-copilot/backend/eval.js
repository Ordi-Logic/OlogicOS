import { ID, validateMessage, TOOL_NAME } from './validate.js';
import { findInstance } from './instance-ref.js';

// Banc d'évaluation du routage : cas « phrase → spécialiste, outils, cibles attendus », rejoués à blanc (`planOnly`).
export const MAX_CASES_EVAL = 60;
const list = (v, max, ok) => (v === undefined ? [] : Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && ok(x)) ? [...new Set(v)] : null);

/** Valide le corps de `PUT /eval/cases/:id` ; retourne { evalCase } ou { error }. */
export function validateCase(id, body) {
  const b = body && typeof body === 'object' ? body : {};
  if (!ID.test(String(id)) || validateMessage(b.message) || b.message.length > 2000) return { error: 'invalid_case' };
  const tools = list(b.tools, 8, (t) => TOOL_NAME.test(t));
  const targets = list(b.targets, 10, (t) => t.length > 0 && t.length <= 80);
  if (!tools || !targets) return { error: 'invalid_case' };
  if (b.specialist !== undefined && b.specialist !== null && b.specialist !== '' && !ID.test(String(b.specialist))) return { error: 'invalid_case' };
  if (b.action && !['read', 'change'].includes(b.action)) return { error: 'invalid_case' };
  return { evalCase: { id: String(id), message: b.message.trim(), specialist: b.specialist || null, tools, targets, action: b.action || null, enabled: b.enabled !== false } };
}

/** Compare un routage à blanc au cas attendu. Seuls les critères renseignés comptent. */
export function scoreCase(c, result, instances = []) {
  const failures = [];
  const intent = result.steps.find((s) => s.step === 'intent');
  if (!intent || intent.status === 'fallback') failures.push({ check: 'routing', got: intent?.reason ?? 'disabled' });
  if (c.specialist && result.specialist !== c.specialist) failures.push({ check: 'specialist', expected: c.specialist, got: result.specialist });
  const missing = c.tools.filter((t) => !result.tools.includes(t));
  if (missing.length) failures.push({ check: 'tools', expected: missing });
  if (c.action && (intent?.action ?? null) !== c.action) failures.push({ check: 'action', expected: c.action, got: intent?.action ?? null });
  if (c.targets.length) {
    const got = new Set((intent?.targets ?? []).map((t) => findInstance(instances, t)?.instanceId ?? t));
    const absent = c.targets.filter((t) => !got.has(findInstance(instances, t)?.instanceId ?? t));
    if (absent.length) failures.push({ check: 'targets', expected: absent });
  }
  return { id: c.id, ok: failures.length === 0, failures, specialist: result.specialist, durationMs: intent?.durationMs ?? null };
}
