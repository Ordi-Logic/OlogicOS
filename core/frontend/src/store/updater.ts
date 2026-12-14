import { useEffect } from 'react';
import { create } from 'zustand';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, useAuth } from '../auth/session';
import { onUpdaterEvent, type UpdateProgress } from '../sdk/socket';

export interface ReleaseInfo { tagName: string; version: string; name: string; publishedAt: string | null; body: string; htmlUrl: string | null; prerelease: boolean; kind: 'patch' | 'minor' | 'major' }
export interface UpdaterStatus {
  currentVersion: string; enabled: boolean; deploymentMode: 'docker' | 'standalone' | 'git'; githubRepo: string;
  latest: ReleaseInfo | null; updateAvailable: boolean; checkedAt: string | null; lastError: string | null;
  running: { historyId: string; step: string; percent: number; from: string; to: string; waiting?: boolean } | null;
  dockerWebhook: boolean | null; autoEligible: boolean;
}
export interface HistoryRow { id: string; from: string; to: string; mode: 'manual' | 'auto'; trigger: string; startedAt: string; finishedAt: string | null; durationMs: number | null; status: 'running' | 'completed' | 'failed' | 'rolled_back'; step: string; logs: { at: string; line: string }[] }

interface ProgressStore { live: UpdateProgress | null; lines: string[]; set: (p: UpdateProgress) => void; clear: () => void }
/** Progression en direct (événement Socket.io `system.update.progress`). */
export const useUpdateProgress = create<ProgressStore>((set) => ({
  live: null, lines: [],
  set: (p) => set((s) => ({ live: p, lines: p.message ? [...s.lines, `${p.step}: ${p.message}`].slice(-200) : s.lines })),
  clear: () => set({ live: null, lines: [] }),
}));

export const UPDATER_QK = ['updater-status'];

/** Statut des mises à jour (admin uniquement) : sondé toutes les 5 minutes, rafraîchi par les événements temps réel. */
export function useUpdaterStatus() {
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  return useQuery({ queryKey: UPDATER_QK, queryFn: () => apiFetch<UpdaterStatus>('/api/system/updater/status'), enabled: isAdmin, refetchInterval: 300_000, retry: false });
}

/** Monte une seule fois (barre supérieure) : relaie les événements temps réel vers le cache et le store. */
export function useUpdaterSocket() {
  const qc = useQueryClient();
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  useEffect(() => {
    if (!isAdmin) return undefined;
    return onUpdaterEvent((kind, e) => {
      if (kind === 'progress') {
        useUpdateProgress.getState().set(e);
        if (e.status !== 'running') { void qc.invalidateQueries({ queryKey: UPDATER_QK }); void qc.invalidateQueries({ queryKey: ['updater-history'] }); }
      } else void qc.invalidateQueries({ queryKey: UPDATER_QK });
    });
  }, [isAdmin, qc]);
}

/** Navigation demandée vers une section des paramètres système (ex. le badge de la barre supérieure → « updates »). */
export const useSystemNav = create<{ section: string | null; go: (s: string) => void; clear: () => void }>((set) => ({ section: null, go: (section) => set({ section }), clear: () => set({ section: null }) }));
