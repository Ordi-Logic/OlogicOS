import { useQuery } from '@tanstack/react-query';
import { ApiError, apiFetch } from '@ologicos/sdk';

export const MODULE_ID = 'module-catalog';
export const API = `/api/modules/${MODULE_ID}`;
export type Edition = 'core' | 'homelab' | 'pro' | 'enterprise';
export type Action = 'install' | 'update' | 'remove';
interface Text { fr: string; en: string }
export interface CatalogModule {
  id: string; edition: Edition; required: boolean; name: Text; description: Text; category: string; singleton: boolean;
  interactions: { module: string; note: Text }[]; dependencies: string[];
  installed: { version: string; error: boolean } | null;
  available: { version: string; minCoreVersion: string | null } | null;
  compatible: boolean; updateAvailable: boolean; local: boolean; instances: number; instanceNames?: string[];
}
export interface Catalog {
  coreVersion: string; blocked: string | null; running: { historyId: string | null; step: string; percent: number } | null;
  editions: { edition: Edition; repo: string; error: string | null; checkedAt: string | null }[]; modules: CatalogModule[];
}
export interface PlanAction { id: string; action: Action; name?: Text; from: string | null; to: string | null; dependencies: string[]; blocks: string[]; blockInstances?: Record<string, string[]> }
export interface Plan { actions: PlanAction[]; blocked: string | null; expect: Record<string, string>; ok: boolean }
export interface Batch { install: string[]; update: string[]; remove: string[] }
export interface HistoryRow { id: string; startedAt: string; mode: string; status: 'running' | 'completed' | 'failed' | 'rolled_back'; batch?: { put: { id: string }[]; remove: string[] }; logs: { at: string; line: string }[] }

export const CATALOG_QK = [MODULE_ID, 'catalog'];
export const HISTORY_QK = [MODULE_ID, 'history'];
export const useCatalog = (enabled: boolean) => useQuery({ queryKey: CATALOG_QK, queryFn: () => apiFetch<Catalog>(`${API}/catalog`), enabled, staleTime: 60_000, retry: false });

export const text = (v: Text | undefined, lng: string) => (lng.startsWith('fr') ? v?.fr : v?.en) ?? '';
export const errCode = (e: unknown) => (e instanceof ApiError ? e.message : 'generic');
export const toBatch = (cart: Record<string, Action>): Batch => {
  const of = (a: Action) => Object.keys(cart).filter((id) => cart[id] === a).sort();
  return { install: of('install'), update: of('update'), remove: of('remove') };
};
const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
export type StateFilter = 'all' | 'installed' | 'available' | 'updates';
export function filterModules(list: CatalogModule[], f: { edition: Edition | 'all'; state: StateFilter; query: string }): CatalogModule[] {
  const q = fold(f.query.trim());
  return list.filter((m) => (f.edition === 'all' || m.edition === f.edition)
    && (f.state === 'all' || (f.state === 'installed' ? !!m.installed : f.state === 'available' ? !m.installed : m.updateAvailable))
    && (!q || fold([m.id, m.name.fr, m.name.en, m.description.fr, m.description.en].join(' ')).includes(q)));
}
