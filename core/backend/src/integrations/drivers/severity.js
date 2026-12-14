import { IntegrationError } from '../errors.js';

export const SEVERITIES = ['info', 'warning', 'critical'];
/** Normalise la sévérité (« error » du bus ⇒ critical). */
export const normSeverity = (s) => (s === 'error' ? 'critical' : SEVERITIES.includes(s) ? s : 'info');
export const COLOR = { info: 0x3498db, warning: 0xf39c12, critical: 0xe74c3c };
export const HEX = { info: '#3498db', warning: '#f39c12', critical: '#e74c3c' };
export const EMOJI = { info: 'ℹ️', warning: '⚠️', critical: '🚨' };
/** Priorité push 1–8 (Gotify : 0–10 ; ntfy : 1–5 → mappée par le driver). */
export const PRIORITY = { info: 3, warning: 5, critical: 8 };
export const NTFY_PRIORITY = { info: 3, warning: 4, critical: 5 };

export const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** Message normalisé commun à tous les drivers de notification. */
export function normalizeMessage(m) {
  const fields = (Array.isArray(m.fields) ? m.fields : []).slice(0, 25)
    .map((f) => ({ name: clip(f?.name, 100) || '-', value: clip(f?.value, 500) || '-', inline: f?.inline === true }));
  return { severity: normSeverity(m.severity), title: clip(m.title, 200) || 'OlogicOS', message: clip(m.message, 4000), fields, module: m.module ?? null, timestamp: new Date().toISOString(), attachments: m.attachments ?? [] };
}
export const ok = (res) => { if (res.ok) return { ok: true }; throw new IntegrationError(res.status === 401 || res.status === 403 ? 'AUTH' : res.status === 404 ? 'NOT_FOUND' : res.status === 429 ? 'QUOTA' : 'FAILED'); };
