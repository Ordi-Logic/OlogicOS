import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, useModuleEvents } from '@ologicos/sdk';

export const MODULE = 'printers';
export const API = `/api/modules/${MODULE}`;

export type Ink = 'black' | 'cyan' | 'magenta' | 'yellow' | 'other';
export type SupplyKind = 'toner' | 'ink' | 'drum' | 'waste' | 'fuser' | 'transfer' | 'cleaner' | 'other';
export type PrinterState = 'ready' | 'printing' | 'toner' | 'error' | 'offline';
export interface Supply { index: string; kind: SupplyKind; color: Ink; description: string; pct: number | null; state: 'ok' | 'known' | 'unknown'; receptacle?: boolean }
export interface Tray { index: string; name: string; media: string; pct: number | null; empty: boolean }
export interface Snapshot {
  ts: number; name: string; host: string; location: string; webUrl: string; printEnabled: boolean;
  status: 'ok' | 'degraded' | 'down'; state: PrinterState; error: string | null; model: string; serial: string | null; protocol: 'snmp' | 'ipp'; protocolLabel: string;
  printerState: string; errors: string[]; lcd: string[]; supplies: Supply[]; trays: Tray[]; pageCount: number | null; lowPct?: number;
}
export interface HistoryDay { day: string; pageCount: number | null; supplies: { index: string; kind: SupplyKind; color: Ink; pct: number }[] }
export interface PrintJob { id: string; ts: string; name: string; source: string; actor: string | null; copies: number; duplex: boolean; transport: string | null; status: 'submitted' | 'completed' | 'failed'; ippJobId: number | null; pages: number | null; code: string | null }

const THROTTLE_MS = 15_000;

/** Un instantané « injoignable » peut ne pas avoir de tableaux (première collecte) : on les garantit. */
export const normalizeSnapshot = (s: Snapshot | null | undefined): Snapshot | null => (s ? { ...s, errors: s.errors ?? [], lcd: s.lcd ?? [], supplies: s.supplies ?? [], trays: s.trays ?? [] } : null);

export function usePrinter(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState(false);
  const alive = useRef(true); const last = useRef(0);
  const load = useCallback(async (refresh = false) => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const r = await apiFetch<{ snapshot: Snapshot | null }>(`${API}/${instanceId}/status${refresh ? '?refresh=true' : ''}`);
      if (alive.current) { setSnapshot(normalizeSnapshot(r.snapshot)); setError(false); }
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);
  useEffect(() => { alive.current = true; setSnapshot(null); void load(); return () => { alive.current = false; }; }, [load]);
  useModuleEvents(MODULE, instanceId, (e) => { if (e.type.startsWith(`${MODULE}.`) && Date.now() - last.current >= THROTTLE_MS) void load(); });
  return { snapshot, error, reload: load };
}

export function useHistory(instanceId: string, days: 30 | 90) {
  const [rows, setRows] = useState<HistoryDay[]>([]);
  useEffect(() => { let on = true; apiFetch<{ samples: HistoryDay[] }>(`${API}/${instanceId}/history?days=${days}`).then((r) => on && setRows(r.samples)).catch(() => on && setRows([])); return () => { on = false; }; }, [instanceId, days]);
  return rows;
}

export function useJobs(instanceId: string, tick: number) {
  const [jobs, setJobs] = useState<PrintJob[]>([]);
  useEffect(() => { let on = true; apiFetch<{ jobs: PrintJob[] }>(`${API}/${instanceId}/jobs?limit=50`).then((r) => on && setJobs(r.jobs)).catch(() => on && setJobs([])); return () => { on = false; }; }, [instanceId, tick]);
  return jobs;
}

/** Consommables d'impression « couleur » à afficher en CMJN (toner ou encre, hors bac récupérateur). */
export const inkSupplies = (s: Snapshot | null | undefined) => (s?.supplies ?? []).filter((x) => (x.kind === 'toner' || x.kind === 'ink') && !x.receptacle);
