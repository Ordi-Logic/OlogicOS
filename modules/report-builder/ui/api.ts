import { useCallback, useEffect, useState } from 'react';
import { apiDownload, apiFetch, useInstances, useModuleEvents } from '@ologicos/sdk';
import type { ArchiveSummary, DbInstance, DbModuleId, DbSchema, DbSectionConfig, Delivery, DeliveryResult, PrintDelivery, PrinterOption, Doc, Lang, MetricSource, Overview, Preset, SourceInfo, Template, TemplateInput } from './types';

export const MODULE_ID = 'report-builder';
const base = (iid: string) => `/api/modules/${MODULE_ID}/instances/${encodeURIComponent(iid)}`;

export const api = {
  overview: (i: string) => apiFetch<Overview>(`${base(i)}/overview`),
  templates: (i: string) => apiFetch<Template[]>(`${base(i)}/templates`),
  presets: (i: string) => apiFetch<Preset[]>(`${base(i)}/presets`),
  sources: (i: string) => apiFetch<SourceInfo[]>(`${base(i)}/sources`),
  metricSources: (i: string) => apiFetch<MetricSource[]>(`${base(i)}/metric-sources`),
  dbSources: (i: string) => apiFetch<DbInstance[]>(`${base(i)}/db-sources`),
  dbSchema: (i: string, moduleId: DbModuleId, instanceId: string, q: { database?: string; schema?: string; name?: string } = {}) => apiFetch<DbSchema>(`${base(i)}/db-sources/${moduleId}/${encodeURIComponent(instanceId)}/schema?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`),
  dbPreview: (i: string, config: DbSectionConfig, lang: Lang) => apiFetch<Doc>(`${base(i)}/db-sources/preview`, { method: 'POST', json: { config, lang } }),
  dbDetect: (i: string, config: DbSectionConfig) => apiFetch<{ fields: string[] }>(`${base(i)}/db-sources/preview`, { method: 'POST', json: { config, detect: true } }),
  saveTemplate: (i: string, t: TemplateInput, id?: string) => apiFetch<Template>(id ? `${base(i)}/templates/${id}` : `${base(i)}/templates`, { method: id ? 'PUT' : 'POST', json: t }),
  deleteTemplate: (i: string, id: string) => apiFetch(`${base(i)}/templates/${id}`, { method: 'DELETE' }),
  clonePreset: (i: string, presetId: string) => apiFetch<Template>(`${base(i)}/presets/${presetId}/clone`, { method: 'POST' }),
  generate: (i: string, id: string, body: { periodDays?: number; from?: string; to?: string; includeAi?: boolean; lang: Lang; delivery?: Delivery | null }) => apiFetch<{ id: string; status: string; deliveries?: DeliveryResult[] }>(`${base(i)}/templates/${id}/generate`, { method: 'POST', json: body }),
  preview: (i: string, template: TemplateInput, periodDays: number, lang: Lang) => apiFetch<Doc>(`${base(i)}/preview`, { method: 'POST', json: { template, periodDays, lang } }),
  archives: (i: string, q: { templateId?: string; from?: string; to?: string } = {}) => apiFetch<ArchiveSummary[]>(`${base(i)}/archives?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`),
  document: (i: string, id: string, lang: Lang) => apiFetch<Doc>(`${base(i)}/archives/${id}/document?lang=${lang}`),
  deleteArchive: (i: string, id: string) => apiFetch(`${base(i)}/archives/${id}`, { method: 'DELETE' }),
  printers: (i: string) => apiFetch<PrinterOption[]>(`${base(i)}/printers`),
  printArchive: (i: string, id: string, body: PrintDelivery & { lang: Lang }) => apiFetch<DeliveryResult>(`${base(i)}/archives/${id}/print`, { method: 'POST', json: body }),
  logo: (i: string) => apiFetch<{ dataUri: string | null }>(`${base(i)}/logo`),
  setLogo: (i: string, dataUri: string) => apiFetch(`${base(i)}/logo`, { method: 'PUT', json: { dataUri } }),
  clearLogo: (i: string) => apiFetch(`${base(i)}/logo`, { method: 'DELETE' }),
  settings: (i: string) => apiFetch<{ organizationName: string; paperFormat: string; defaultOrientation: string; retentionDays: number }>(`${base(i)}/settings`),
};

/** Télécharge un export (Bearer en mémoire : jamais de lien direct). */
export async function downloadExport(iid: string, archiveId: string, format: 'pdf' | 'html' | 'md' | 'csv', lang: Lang, section?: string): Promise<void> {
  const { blob, filename } = await apiDownload(`${base(iid)}/archives/${archiveId}/export/${format}?lang=${lang}${section ? `&section=${encodeURIComponent(section)}` : ''}`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/** Le module est singleton : l'instance est unique (ou celle passée par le cœur). */
export function useReportInstance(initial?: string) {
  const { data = [] } = useInstances(MODULE_ID);
  const inst = data.find((i) => i.id === initial) ?? data.find((i) => i.enabled !== false) ?? data[0];
  return inst;
}

/** Charge une ressource ; se rafraîchit sur les événements du module (génération / modèles modifiés). */
export function useLoad<T>(instanceId: string | undefined, load: (iid: string) => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(() => (instanceId ? load(instanceId).then((d) => { setData(d); setError(false); }).catch(() => setError(true)) : Promise.resolve()), [instanceId, ...deps]);
  useEffect(() => { void reload(); }, [reload]);
  useModuleEvents(MODULE_ID, instanceId, () => { void reload(); });
  return { data, error, reload };
}
