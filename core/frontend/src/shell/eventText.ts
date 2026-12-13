import type { TFunction } from 'i18next';
import type { Severity, SystemEvent } from '../types';

export const severityClass = (s: Severity) => ({
  info: { text: 'text-hud-primary', border: 'border-hud-border', bg: 'bg-hud-accent/15' },
  warning: { text: 'text-hud-warn', border: 'border-hud-warn/60', bg: 'bg-hud-warn/15' },
  error: { text: 'text-hud-danger', border: 'border-hud-danger/60', bg: 'bg-hud-danger/15' },
  critical: { text: 'text-hud-danger', border: 'border-hud-danger', bg: 'bg-hud-danger/25' },
}[s] ?? { text: 'text-hud-primary', border: 'border-hud-border', bg: 'bg-hud-accent/15' });

/** Texte lisible d'un événement : message du payload s'il existe, sinon le type et la source. */
export function describeEvent(e: SystemEvent, t: TFunction): string {
  const msg = typeof e.payload?.message === 'string' ? e.payload.message : typeof e.payload?.error === 'string' ? e.payload.error : '';
  const host = typeof e.payload?.host === 'string' ? e.payload.host : '';
  const src = [e.moduleId, host || (e.instanceId && e.instanceId.slice(0, 8))].filter(Boolean).join(' · ');
  // Cœur : `events.types.<type>` ; module : `events.<nom>` dans son propre namespace (`<moduleId>.<nom>` → clé `events.<nom>`).
  const short = e.moduleId && e.type.startsWith(`${e.moduleId}.`) ? e.type.slice(e.moduleId.length + 1) : null;
  const label = short
    ? t(`events.${short}`, { ns: `mod:${e.moduleId}`, defaultValue: e.type })
    : t(`events.types.${e.type}`, { defaultValue: e.type });
  return [label, src && `(${src})`, msg && `— ${msg}`].filter(Boolean).join(' ') || t('common.error');
}
