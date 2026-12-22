import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError, useModuleEvents } from '@ologicos/sdk';

export const MODULE = 'automation-engine';
export const B = `/api/modules/${MODULE}`;

export type StepType = 'mcp_tool' | 'delay' | 'notification' | 'http_webhook' | 'notify' | 'send_email' | 'store_file' | 'generate_report' | 'parallel';
export interface ActionStep {
  stepId: string; name: string; type: StepType; onError: 'stop' | 'continue';
  toolName?: string; instanceId?: string; arguments?: Record<string, unknown>;
  seconds?: number; severity?: 'info' | 'warning' | 'critical'; title?: string; message?: string;
  method?: 'GET' | 'POST'; url?: string; headers?: Record<string, string>; body?: unknown; host?: string; steps?: ActionStep[];
  templateId?: string; periodDays?: number; includeAiSummary?: boolean; deliver?: boolean;
  to?: string; subject?: string; path?: string; filename?: string; content?: string; contentType?: string;
}
export interface Condition {
  kind?: 'payload' | 'time' | 'mcp'; path?: string; op?: string; value?: unknown; from?: string; to?: string;
  toolName?: string; instanceId?: string; arguments?: Record<string, unknown>;
  operator?: 'AND' | 'OR'; items?: Condition[];
}
export interface Trigger { type: 'module_event' | 'schedule' | 'webhook' | 'manual'; eventType?: string; sourceModuleId?: string; sourceInstanceId?: string; cron?: string; everySec?: number; tokenHint?: string }
export interface RuleDraft {
  id?: string; name: string; description: string; enabled: boolean; category: string; tags: string[]; pinned: boolean;
  cooldownSec: number; maxExecutionsPerHour: number; executionDepthLimit: number;
  trigger: Trigger; conditions: { operator: 'AND' | 'OR'; items: Condition[] }; actions: ActionStep[];
}
export interface Rule extends RuleDraft {
  id: string; blueprintId?: string; confirmOnEnable?: boolean; nextRunAt?: string | null;
  stats: { runs: number; lastRunAt: string | null; lastStatus: string | null };
}
export interface ToolDef { name: string; moduleId: string | null; description: string; inputSchema: { properties?: Record<string, SchemaProp>; required?: string[] }; readOnly: boolean; destructive: boolean }
export interface SchemaProp { type?: string; enum?: unknown[]; description?: string; default?: unknown }
export interface EventDef { moduleId: string | null; type: string; sample: Record<string, unknown> | null }
export interface Catalog { events: EventDef[]; tools: ToolDef[] }
export interface StepRun { stepId: string; name: string; type: string; parentId?: string; status: string; durationMs?: number; input?: unknown; output?: unknown; error?: string }
export interface Run {
  _id: string; ruleId: string; ruleName: string; dryRun: boolean; depth: number; status: string; startedAt: string; durationMs?: number;
  trigger: { type: string; eventType: string | null; payload: unknown }; steps: StepRun[]; conditions?: { pass: boolean; details: unknown[] }; suppressed?: number; error?: string | null;
}
export interface Summary {
  activeRules: number; totalRules: number; runs24h: { success: number; partial: number; failed: number };
  lastRun: { id: string; ruleName: string; status: string; startedAt: string } | null; pinned: { id: string; name: string; destructive: boolean }[];
}

/** Code d'erreur serveur lisible : "actions[1].toolName: unknown_tool" → { path, code }. */
export const parseDetail = (d: string) => { const i = d.lastIndexOf(': '); return i < 0 ? { path: '', code: d } : { path: d.slice(0, i), code: d.slice(i + 2) }; };
export interface Failure { code: string; details: string[] }
export const toFailure = (e: unknown): Failure => (e instanceof ApiError ? { code: e.message || 'generic', details: e.details } : { code: 'generic', details: [] });

/** GET avec rechargement manuel et sur événements du module. */
export function useLoad<T>(path: string | null, refreshOnEvents = true) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState(false);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    try { const r = await apiFetch<T>(path); if (n === seq.current) { setData(r); setError(false); } } catch { if (n === seq.current) setError(true); }
  }, [path]);
  useEffect(() => { void load(); }, [load]);
  useModuleEvents(MODULE, undefined, (e) => {
    if (refreshOnEvents && (e.type === 'automation-engine.run-updated' || e.type === 'automation-engine.rule-changed')) void load();
  });
  return { data, error, reload: load };
}

export const post = <T,>(path: string, json?: unknown) => apiFetch<T>(`${B}${path}`, { method: 'POST', json: json ?? {} });
export const put = <T,>(path: string, json: unknown) => apiFetch<T>(`${B}${path}`, { method: 'PUT', json });
export const del = <T,>(path: string) => apiFetch<T>(`${B}${path}`, { method: 'DELETE' });

export const emptyDraft = (): RuleDraft => ({
  name: '', description: '', enabled: false, category: 'custom', tags: [], pinned: false,
  cooldownSec: 60, maxExecutionsPerHour: 10, executionDepthLimit: 3,
  trigger: { type: 'module_event', eventType: '' }, conditions: { operator: 'AND', items: [] }, actions: [],
});

export const statusTone = (s: string) => (s === 'success' || s === 'ok' ? 'text-hud-ok' : s === 'failed' || s === 'error' ? 'text-hud-danger' : s === 'partial' || s.startsWith('skipped') || s === 'interrupted' ? 'text-hud-warn' : 'text-hud-muted');
export const targetModules = (r: { actions: ActionStep[] }, tools: ToolDef[]) => {
  const out = new Set<string>();
  const visit = (steps: ActionStep[]) => steps.forEach((s) => { if (s.type === 'parallel') visit(s.steps ?? []); else if (s.type === 'generate_report') out.add('report-builder'); else if (s.type === 'mcp_tool') out.add(tools.find((t) => t.name === s.toolName)?.moduleId ?? s.toolName?.split('_')[0] ?? ''); else out.add(s.type); });
  visit(r.actions);
  return [...out].filter(Boolean);
};
