import { useCallback, useRef, useState } from 'react';
import { useReportStale } from '../components/StaleZone';
import { useLiveData } from './liveData';
import { useModuleEvents } from './socket';

export interface ModuleSnapshotOptions<T> {
  moduleId: string;
  /** `undefined` = inactif (sauf pour un module sans instance : préciser `key`). */
  instanceId: string | undefined;
  /** Chargement ; transmettre `signal` à `apiFetch`. */
  fetch: (signal: AbortSignal) => Promise<T>;
  /** Types d'événements qui déclenchent un rechargement ; absent = tout événement du module. */
  events?: string | string[];
  /** Écart minimal entre deux rechargements provoqués par un événement. */
  throttleMs?: number;
}

export interface ModuleSnapshot<T> {
  data: T | undefined;
  error: unknown;
  /** Heure (ms) du dernier événement retenu. */
  lastEventAt: number;
  reload: () => Promise<void>;
  /** Remplace la donnée (réponse d'une action) sans attendre le prochain chargement. */
  mutate: (next: (current: T | undefined) => T) => void;
  updatedAt: number | null;
  stale: boolean;
}

/**
 * Dernier instantané d'une instance, rechargé sur les événements du module. Mêmes garanties que `useLiveData` :
 * une réponse tardive d'une autre instance est ignorée, rien n'est chargé hors écran et le badge « données périmées »
 * de la fenêtre ou du widget est alimenté automatiquement.
 */
export function useModuleSnapshot<T>({ moduleId, instanceId, fetch, events, throttleMs = 2000 }: ModuleSnapshotOptions<T>): ModuleSnapshot<T> {
  const last = useRef(0);
  const [lastEventAt, setLastEventAt] = useState(0);
  const load = useCallback((signal: AbortSignal) => { last.current = Date.now(); return fetch(signal); }, [fetch]);
  const { data, error, reload, mutate, invalidate, updatedAt, stale } = useLiveData<T>(instanceId ? load : null, { key: `${moduleId}:${instanceId ?? ''}` });
  useModuleEvents(moduleId, instanceId, (e) => {
    if (events !== undefined && !(Array.isArray(events) ? events.includes(e.type) : e.type === events)) return;
    setLastEventAt(Date.now());
    if (Date.now() - last.current >= throttleMs) invalidate();
  });
  useReportStale(stale, updatedAt);
  return { data, error, lastEventAt, reload, mutate, updatedAt, stale };
}
