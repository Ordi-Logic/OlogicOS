import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, useModuleEvents } from '@ologicos/sdk';
import type { Board, BoardResponse, Catalog, DbInstance, DbModuleId, DbSchema, QueryResult, Range, TemplateInfo } from './types';

const BASE = '/api/modules/custom-charts';

export const fetchBoard = (id: string) => apiFetch<BoardResponse>(`${BASE}/instances/${encodeURIComponent(id)}/board`);
export const saveBoard = (id: string, board: Board) => apiFetch<Board>(`${BASE}/instances/${encodeURIComponent(id)}/board`, { method: 'PUT', json: board });
export const runQuery = (id: string, body: { range: Range; draft?: Board; from?: number; to?: number }) =>
  apiFetch<QueryResult>(`${BASE}/instances/${encodeURIComponent(id)}/query`, { method: 'POST', json: body });
export const fetchCatalog = () => apiFetch<Catalog>(`${BASE}/catalog`);
export const fetchTemplates = () => apiFetch<TemplateInfo[]>(`${BASE}/templates`);
export const fetchDbSources = () => apiFetch<DbInstance[]>(`${BASE}/db-sources`);
export const fetchDbSchema = (moduleId: DbModuleId, instanceId: string, p: { database?: string; schema?: string; name?: string }) =>
  apiFetch<DbSchema>(`${BASE}/db-sources/${moduleId}/${encodeURIComponent(instanceId)}/schema?${new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][])}`);
export const fetchEvents = () => apiFetch<string[]>(`${BASE}/events`);
export const fetchValue = (q: { moduleId: string; instanceId: string; path: string; collection?: string }) =>
  apiFetch<{ value: number | null; ts: string | null }>(`${BASE}/catalog/value?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`);

export interface Zoom { from: number; to: number }

/** Charge le tableau d'une instance (+ config). */
export function useBoard(instanceId: string | undefined) {
  const [data, setData] = useState<BoardResponse | null>(null);
  const [error, setError] = useState(false);
  const reload = useCallback(() => {
    if (!instanceId) return Promise.resolve();
    return fetchBoard(instanceId).then((d) => { setData(d); setError(false); }).catch(() => setError(true));
  }, [instanceId]);
  useEffect(() => { setData(null); void reload(); }, [reload]);
  return { data, error, reload, setData };
}

/**
 * Résultat de requête, rafraîchi : (1) par l'événement Socket.io `custom-charts.updated`, (2) par repli d'intervalle.
 * `draft` (éditeur) → aperçu d'un tableau non sauvegardé, avec débounce.
 */
export function useQueryData(instanceId: string | undefined, range: Range, opts: { refreshSec?: number; draft?: Board; zoom?: Zoom | null; enabled?: boolean } = {}) {
  const { refreshSec = 30, draft, zoom = null, enabled = true } = opts;
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const draftKey = draft ? JSON.stringify(draft) : '';
  const run = useCallback(() => {
    if (!instanceId || !enabled) return;
    const n = ++seq.current;
    setLoading(true);
    runQuery(instanceId, { range, ...(zoom ? { from: Math.floor(zoom.from), to: Math.ceil(zoom.to) } : {}), ...(draftKey ? { draft: JSON.parse(draftKey) as Board } : {}) })
      .then((r) => { if (n === seq.current) { setResult(r); setError(false); } })
      .catch(() => { if (n === seq.current) setError(true); })
      .finally(() => { if (n === seq.current) setLoading(false); });
  }, [instanceId, range, zoom?.from, zoom?.to, draftKey, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(run, draftKey ? 400 : 0); return () => clearTimeout(t); }, [run, draftKey]);
  useEffect(() => {
    if (zoom || !enabled) return undefined;
    const t = setInterval(run, Math.max(5, refreshSec) * 1000);
    return () => clearInterval(t);
  }, [run, refreshSec, zoom, enabled]);
  const lastEvt = useRef(0);
  useModuleEvents('custom-charts', instanceId, (e) => {
    if (e.type !== 'custom-charts.updated' || zoom || draftKey || Date.now() - lastEvt.current < 1000) return;
    lastEvt.current = Date.now();
    run();
  });
  return { result, error, loading, reload: run };
}
