import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents } from '@ologicos/sdk';

export const MODULE = 'incident-center';
export const B = `/api/modules/${MODULE}`;

export type Severity = 'info' | 'warning' | 'critical';
export type Status = 'open' | 'acknowledged' | 'suppressed' | 'resolved';
export interface TimelineEntry { type: string; at: string; by?: string; note?: string; [k: string]: unknown }
export type MetricState = 'ok' | 'warn' | 'danger' | 'unknown';
export interface Metric { label: string; value: number | string; unit: string; threshold: number | string | null; direction?: 'above' | 'below'; state: MetricState }
export interface ContextLine { instanceName: string | null; entityName: string | null; entityType: string | null; ip: string | null; keyMetric: Metric | null }
export interface DeepLink { moduleId: string; instanceId: string | null; entityType: string | null; entityId: string | null }
export interface ImpactItem { incidentId?: string; name: string; moduleId: string | null; instanceId: string | null; entityType?: string | null; severity?: Severity; status?: string | null }
export interface AiTriage { status: 'pending' | 'done' | 'failed'; at: string; probableCause?: string; suggestedChecks?: string[] }
export interface Diagnostics {
  version: number; capturedAt: string; partial: boolean; summary: string | null;
  target: { moduleId: string; moduleName: string; instanceId: string; instanceName: string | null; entityType: string | null; entityId: string | null; entityName: string | null; ipAddress: string | null; fqdn: string | null; deepLink: DeepLink | null };
  snapshot: { metrics: Metric[]; rawError: string | null; topologyContext: { parent: (ImpactItem & { ips?: string[] }) | null; upstreamCount: number; impacted: ImpactItem[] } };
  suggestedActions: { label: string; actionType: string; payload: Record<string, unknown> }[];
  aiTriage: AiTriage | null;
}
export interface Incident {
  id: string; fingerprint: string; title: { fr: string; en: string }; eventType: string; severity: Severity; status: Status;
  sourceModule: string; sourceInstanceId: string; sourceInstanceName: string | null; sourceEntityId: string;
  occurrenceCount: number; firstSeenAt: string; lastSeenAt: string; acknowledgedAt: string | null; acknowledgedBy: string | null; resolvedAt: string | null;
  parentIncidentId: string | null; correlated: boolean; childCount?: number; escalating?: boolean; suppressedUntil?: string | null;
  contextLine?: ContextLine | null; diagnostics?: Diagnostics | null; copilotAvailable?: boolean;
  suppressedBy?: { maintenanceId: string; name: string } | null; timeline?: TimelineEntry[]; children?: Incident[];
}
export interface Summary {
  critical: number; warning: number; info: number; suppressed: number; unacknowledged: number; correlated: number; observing?: number; activeMaintenances: number; mttrMs: number | null;
  top: { contextLine?: ContextLine | null; id: string; title: { fr: string; en: string }; severity: Severity; occurrenceCount: number; correlated: boolean; escalating: boolean; sourceModule: string; firstSeenAt: string }[];
}
export interface ObservedAlert {
  id: string; eventType: string; sourceModule: string; sourceInstanceId: string; sourceEntityId: string; severity: Severity | null;
  streak: number; required: number; intervalSec: number; firstSeenAt: string; confirmsAt: string;
}
export interface Maintenance {
  id: string; name: string; reason: string; kind: 'once' | 'recurring'; enabled: boolean; state: 'active' | 'scheduled' | 'ended' | 'disabled';
  target: { moduleId?: string; instanceId?: string; entityId?: string }; start?: string; end?: string; nextStart: string | null; activeUntil: string | null;
  recurrence?: { daysOfWeek: number[]; startTime: string; durationMin: number };
}
export interface Step { afterMin: number; channel: 'notification' | 'email'; integrationId: string; to?: string; onlySeverity?: 'critical' }
export interface Policy {
  id: string; name: string; enabled: boolean; priority: number; lang: 'fr' | 'en'; notifyOnResolve: boolean;
  match: { modules: string[]; instanceIds: string[]; minSeverity: Severity }; steps: Step[];
}
export interface Stats {
  days: number; total: number; resolved: number; active: number; bySeverity: Record<Severity, number>; mttrMs: number | null;
  topSources: { sourceModule: string; count: number }[]; noisy: { fingerprint: string; title: { fr: string; en: string }; sourceModule: string; occurrences: number }[];
}

export interface Failure { code: string; details: string[] }
export const toFailure = (e: unknown): Failure => (e instanceof ApiError ? { code: e.message || 'generic', details: e.details } : { code: 'generic', details: [] });

/** GET rechargé sur les événements du module et par sondage léger (le bus peut manquer un événement). */
export function useLoad<T>(path: string | null, pollMs = 10_000) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState(false);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    try { const r = await apiFetch<T>(path); if (n === seq.current) { setData(r); setError(false); } } catch { if (n === seq.current) setError(true); }
  }, [path]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!pollMs) return undefined; const h = setInterval(() => { void load(); }, pollMs); return () => clearInterval(h); }, [load, pollMs]);
  useModuleEvents(MODULE, undefined, (e) => { if (e.type.startsWith('incident-center.')) void load(); });
  return { data, error, reload: load };
}

export const post = <T,>(path: string, json?: unknown) => apiFetch<T>(`${B}${path}`, { method: 'POST', json: json ?? {} });
export const put = <T,>(path: string, json: unknown) => apiFetch<T>(`${B}${path}`, { method: 'PUT', json });
export const del = <T,>(path: string) => apiFetch<T>(`${B}${path}`, { method: 'DELETE' });

export const sevTone = (s: Severity) => (s === 'critical' ? 'text-hud-danger' : s === 'warning' ? 'text-hud-warn' : 'text-hud-muted');
export const sevDot = (s: Severity) => (s === 'critical' ? 'bg-hud-danger' : s === 'warning' ? 'bg-hud-warn' : 'bg-hud-muted');
export const titleOf = (i: { title: { fr: string; en: string }; fingerprint?: string }, lang: string) => (lang.startsWith('en') ? i.title.en : i.title.fr);

/** { value, unit } pour `unit.<unit>` : secondes→min→h→j. */
export function humanDuration(ms: number): { value: number; unit: 'min' | 'h' | 'd' } {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 120) return { value: min, unit: 'min' };
  if (min < 48 * 60) return { value: Math.round(min / 6) / 10, unit: 'h' };
  return { value: Math.round(min / 144) / 10, unit: 'd' };
}

export type T = TFunction<'mod:incident-center'>;
/** `98% CPU` / `2 j SSL` : valeur + libellé traduit (`metric.<label>`, repli sur le libellé brut). */
export function metricText(m: Metric, t: T): string {
  const unit = !m.unit ? '' : m.unit === '%' ? '%' : ` ${m.unit === 'd' || m.unit === 'h' || m.unit === 'min' ? t(`unit.${m.unit}`) : m.unit}`;
  return `${m.value}${unit} ${t(`metric.${m.label}`, { defaultValue: m.label })}`;
}
/** Ligne de contexte dense : `[Instance] • [Entité / IP] • [Métrique clé]`. */
export function contextText(c: ContextLine | null | undefined, fallbackInstance: string | null | undefined, t: T): string {
  const entity = [c?.entityName, c?.ip].filter(Boolean).join(' / ');
  return [c?.instanceName ?? fallbackInstance, entity, c?.keyMetric ? metricText(c.keyMetric, t) : null].filter(Boolean).join(' • ');
}
/** `Depuis 14 min`. */
export function sinceText(firstSeenAt: string, t: T, now = Date.now()): string {
  const d = humanDuration(Math.max(0, now - +new Date(firstSeenAt)));
  return t('widget.since', { value: d.value, unit: t(`unit.${d.unit}`) });
}
