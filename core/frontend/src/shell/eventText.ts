import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useInstances } from '../sdk/data';
import type { Severity, SystemEvent } from '../types';

export const severityClass = (s: Severity) => ({
  info: { text: 'text-hud-primary', border: 'border-hud-border', bg: 'bg-hud-accent/15' },
  warning: { text: 'text-hud-warn', border: 'border-hud-warn/60', bg: 'bg-hud-warn/15' },
  error: { text: 'text-hud-danger', border: 'border-hud-danger/60', bg: 'bg-hud-danger/15' },
  critical: { text: 'text-hud-danger', border: 'border-hud-danger', bg: 'bg-hud-danger/25' },
}[s] ?? { text: 'text-hud-primary', border: 'border-hud-border', bg: 'bg-hud-accent/15' });

type Payload = Record<string, unknown>;

/** Valeur affichable d'un champ du payload (`a.b` accepté) : scalaire ou liste de scalaires, bornée ; sinon null. */
function field(p: Payload, path: string): string | null {
  let v: unknown = p;
  for (const k of path.split('.')) v = v && typeof v === 'object' && Object.hasOwn(v, k) ? (v as Payload)[k] : null;
  if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' || typeof x === 'number')) v = v.join(', ');
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  return String(v).slice(0, 300) || null;
}

/** Remplit le premier gabarit dont tous les `{{champ}}` existent ; null si aucun. */
export function fillTemplate(templates: unknown, p: Payload): string | null {
  for (const tpl of Array.isArray(templates) ? templates : [templates]) {
    if (typeof tpl !== 'string' || !tpl) continue;
    let complete = true;
    const out = tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, path: string) => {
      const v = field(p, path);
      if (v === null) complete = false;
      return v ?? '';
    });
    if (complete) return out;
  }
  return null;
}

function moduleMap(t: TFunction, moduleId: string, key: string): Record<string, unknown> {
  const v: unknown = t(key, { ns: `mod:${moduleId}`, returnObjects: true, defaultValue: {} });
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

/** Phrase d'une action auditée `{ action, target }` : `eventActions["<action>:<verbe>"]` puis `eventActions["<action>"]`. */
function describeAction(action: string, target: string, map: Record<string, unknown>): string {
  const code = action.replace(/^(mcp|ui)\./, '');
  const cut = target.lastIndexOf(':');
  const verb = cut >= 0 ? target.slice(cut + 1) : target;
  const specific = verb ? map[`${code}:${verb}`] : undefined;
  if (typeof specific === 'string') return fillTemplate(specific.replace(/\{\{\s*target\s*\}\}/g, () => (cut >= 0 ? target.slice(0, cut) : '')), {}) ?? specific;
  const generic = map[code];
  if (typeof generic === 'string') {
    if (!/\{\{\s*target\s*\}\}/.test(generic)) return generic;
    if (target) return generic.replace(/\{\{\s*target\s*\}\}/g, () => target);
  }
  return [typeof generic === 'string' ? generic.replace(/\{\{\s*target\s*\}\}/g, '').trim() : code, target].filter(Boolean).join(' — ');
}

const SUCCESS = new Set(['ok', 'started', 'applied', 'created', 'enabled', 'disabled', 'partial']);
/** Champs essayés, dans l'ordre, quand le module ne fournit pas de gabarit pour l'événement. */
const FALLBACK_FIELDS = ['entity.name', 'unit', 'name', 'service', 'node', 'container', 'mount', 'pool', 'disk', 'targetName', 'ip', 'error', 'code', 'reason'];

/**
 * Texte lisible d'un événement : ce qui s'est passé, sur quoi, sur quelle instance, par qui.
 * Les précisions viennent des locales du module (`eventDetails`, `eventActions`) ; le cœur ne connaît aucun événement.
 */
export function describeEvent(e: SystemEvent, t: TFunction, instanceName?: string | null): string {
  const p: Payload = e.payload ?? {};
  const short = e.moduleId && e.type.startsWith(`${e.moduleId}.`) ? e.type.slice(e.moduleId.length + 1) : null;
  // Cœur : `events.types.<type>` ; module : `events.<nom>` dans son propre namespace (`<moduleId>.<nom>` → clé `events.<nom>`).
  const label = short
    ? t(`events.${short}`, { ns: `mod:${e.moduleId}`, defaultValue: e.type })
    : t(`events.types.${e.type}`, { defaultValue: e.type });

  const action = typeof p.action === 'string' && typeof p.target === 'string' && typeof p.result === 'string' ? p.action : null;
  let what: string;
  if (e.type.startsWith('core.error.')) {
    // Rapport d'erreur : nature, endroit (route de l'API, sinon premier cadre de pile) et répétitions.
    const frame = Array.isArray(p.stack) && typeof p.stack[0] === 'string' ? p.stack[0] : null;
    const at = (e.type === 'core.error.http' ? field(p, 'where') : null) ?? frame;
    const times = typeof p.count === 'number' && p.count > 1 ? `×${p.count}` : null;
    what = [label, [field(p, 'name'), field(p, 'code'), at, times].filter(Boolean).join(' · ')].join(t('events.sep'));
  } else if (action !== null && e.moduleId) {
    const result = p.result as string;
    const outcome = SUCCESS.has(result) ? t(`events.result.${result}`) : t('events.result.failed', { code: result });
    what = [describeAction(action, p.target as string, moduleMap(t, e.moduleId, 'eventActions')), outcome].join(t('events.sep'));
  } else {
    const detail = (short && e.moduleId ? fillTemplate(moduleMap(t, e.moduleId, 'eventDetails')[short], p) : null)
      ?? FALLBACK_FIELDS.map((k) => field(p, k)).find((v) => v !== null && v !== instanceName) ?? null;
    what = detail ? [label, detail].join(t('events.sep')) : label;
  }

  const host = typeof p.host === 'string' ? p.host : '';
  const src = instanceName || [e.moduleId, host || (e.instanceId && e.instanceId.slice(0, 8))].filter(Boolean).join(' · ');
  const msg = typeof p.message === 'string' ? p.message : '';
  const by = p.by === 'mcp' || action?.startsWith('mcp.') ? t('events.viaMcp') : e.actor ? t('events.by', { who: e.actor }) : '';
  return [what, src && `(${src})`, msg && `— ${msg}`, by && `· ${by}`].filter(Boolean).join(' ') || t('common.error');
}

/** `describeEvent` avec résolution du nom de l'instance (repli sur son id tronqué si elle n'existe plus). */
export function useDescribeEvent(): (e: SystemEvent) => string {
  const { t } = useTranslation();
  const { data } = useInstances();
  const names = useMemo(() => new Map((Array.isArray(data) ? data : []).map((i) => [String(i.id), i.name])), [data]);
  return useCallback((e: SystemEvent) => describeEvent(e, t, e.instanceId ? names.get(e.instanceId) : null), [t, names]);
}
