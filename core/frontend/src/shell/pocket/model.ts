import type { Instance, InstanceStatus, ModuleInfo, PocketQuickAction } from '../../types';

export type PocketTab = 'urgence' | 'modules' | 'assistant' | 'system';
export const POCKET_TABS: readonly { id: PocketTab; icon: string }[] = [
  { id: 'urgence', icon: 'alert' }, { id: 'modules', icon: 'layers' }, { id: 'assistant', icon: 'cpu' }, { id: 'system', icon: 'shield' },
];

export type PocketGroup = 'infrastructure' | 'network' | 'server' | 'database' | 'home' | 'ops' | 'tools' | 'other';
export const POCKET_GROUPS: readonly PocketGroup[] = ['infrastructure', 'network', 'server', 'database', 'home', 'ops', 'tools', 'other'];
const GROUP_OF: Record<string, PocketGroup> = {
  infrastructure: 'infrastructure', virtualization: 'infrastructure', storage: 'infrastructure', hardware: 'infrastructure', system: 'infrastructure', admin: 'infrastructure',
  network: 'network', server: 'server', database: 'database', iot: 'home', domotics: 'home', tools: 'tools', media: 'home', telephony: 'home',
  operations: 'ops', monitoring: 'ops', backup: 'ops', analytics: 'ops', automation: 'ops', ai: 'ops',
};
/** Regroupe les catégories de manifeste (libres) en 6 familles + « autres ». */
export const groupOf = (category?: string): PocketGroup => GROUP_OF[category ?? ''] ?? 'other';

const RANK: Record<InstanceStatus, number> = { unknown: 0, ok: 1, degraded: 2, down: 3 };
/** Pire état parmi les instances actives d'un module (`unknown` s'il n'y en a aucune). */
export function worstStatus(instances: Pick<Instance, 'status' | 'enabled'>[]): InstanceStatus {
  let w: InstanceStatus = 'unknown';
  for (const i of instances) if (i.enabled && RANK[i.status] > RANK[w]) w = i.status;
  return w;
}

/** Texte localisé : chaîne simple ou `{ fr, en }` (ex. titres d'incident-center). */
export type Localized = string | Record<string, string | undefined> | null | undefined;
export function localized(v: unknown, lang: string): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const pick = o[lang] ?? o.fr ?? o.en ?? Object.values(o).find((x) => typeof x === 'string');
    return typeof pick === 'string' ? pick : '';
  }
  return '';
}
/** Ligne de contexte : chaîne, ou objet `{ instanceName, entityName, ip, keyMetric }` → « instance · entité · ip ». Jamais un objet. */
export function contextText(v: unknown, lang: string): string {
  if (typeof v === 'string') return v;
  if (!v || typeof v !== 'object') return '';
  const o = v as Record<string, unknown>;
  if (o.fr !== undefined || o.en !== undefined) return localized(v, lang);
  const m = o.keyMetric as { label?: unknown; value?: unknown; unit?: unknown } | null | undefined;
  const metric = m && m.value != null ? `${localized(m.label, lang)} ${String(m.value)}${typeof m.unit === 'string' ? ` ${m.unit}` : ''}`.trim() : '';
  return [o.instanceName, o.entityName, o.ip, metric].filter((x): x is string => typeof x === 'string' && x !== '').join(' · ');
}

/** Incident brut renvoyé par un module : champs textuels possiblement localisés. */
export interface RawIncident { id: string; title: unknown; severity: PocketIncident['severity']; status: string; contextLine?: unknown }
export const normalizeIncident = (r: RawIncident, lang: string): PocketIncident => ({
  id: String(r.id), title: localized(r.title, lang) || String(r.id), severity: r.severity, status: r.status, contextLine: contextText(r.contextLine, lang) || undefined,
});

export interface PocketIncident { id: string; title: string; severity: 'info' | 'warning' | 'error' | 'critical'; status: string; contextLine?: string }
export interface ModuleIncident extends PocketIncident { moduleId: string }

export interface PocketAction extends PocketQuickAction { key: string; moduleId: string }
export const actionKey = (moduleId: string, id: string) => `${moduleId}:${id}`;

/** Modules chargés qui contribuent à Pocket (le cœur ne connaît aucun module : tout vient du manifeste). */
export const loaded = (modules: ModuleInfo[]) => modules.filter((m) => m.status === 'loaded' && m.manifest);
/** Modules à proposer dans l'interface : chargés et non masqués par l'administrateur. */
export const visible = (modules: ModuleInfo[]) => loaded(modules).filter((m) => !m.hidden);
export const incidentSources = (modules: ModuleInfo[]) => loaded(modules).filter((m) => m.manifest!.ui?.pocket?.incidents);
export const chatModule = (modules: ModuleInfo[]) => loaded(modules).find((m) => m.manifest!.ui?.pocket?.chat);
export function pocketActions(modules: ModuleInfo[]): PocketAction[] {
  return loaded(modules).flatMap((m) => (m.manifest!.ui?.pocket?.quickActions ?? []).map((a) => ({ ...a, key: actionKey(m.id, a.id), moduleId: m.id })));
}

/** Les incidents arrivent triés par le module ; on garde un tri stable par gravité pour l'affichage. */
const SEV: Record<string, number> = { critical: 3, error: 2, warning: 1, info: 0 };
export const bySeverity = (a: PocketIncident, b: PocketIncident) => (SEV[b.severity] ?? 0) - (SEV[a.severity] ?? 0);
