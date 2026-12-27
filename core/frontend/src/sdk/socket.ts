import { io, type Socket } from 'socket.io-client';
import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { getAccessToken, refreshSession, useAuth } from '../auth/session';
import type { SystemEvent } from '../types';

let socket: Socket | null = null;
const refs = new Map<string, { moduleId: string; instanceId?: string; count: number }>();
const listeners = new Set<(e: SystemEvent) => void>();
/** Événement privé à l'utilisateur connecté (flux d'un module, jamais diffusé aux autres). */
export interface UserEvent { type: string; moduleId: string; ts: number; payload: Record<string, unknown> }
const userListeners = new Set<(e: UserEvent) => void>();

/** Événements `system.update.*` (salle admin) : progression et disponibilité d'une mise à jour. */
export interface UpdateProgress { historyId: string | null; step: string; percent: number; status: 'running' | 'completed' | 'failed' | 'rolled_back'; message: string; from: string | null; to: string | null }
const updateListeners = new Set<(kind: 'progress' | 'available', e: UpdateProgress) => void>();
export function onUpdaterEvent(fn: (kind: 'progress' | 'available', e: UpdateProgress) => void): () => void {
  updateListeners.add(fn);
  return () => updateListeners.delete(fn);
}

/** Événement `system.modules.progress` (salle admin) : avancement d'un lot du catalogue de modules. */
export interface ModuleBatchProgress { historyId: string | null; step: string; percent: number; status: 'running' | 'completed' | 'failed' | 'rolled_back'; message: string; moduleId?: string }
const batchListeners = new Set<(e: ModuleBatchProgress) => void>();
/** Écoute l'avancement des lots de modules. Reçu par les administrateurs seulement. */
export function useModuleBatchProgress(fn: (e: ModuleBatchProgress) => void): void {
  const ref = useRef(fn);
  useEffect(() => { ref.current = fn; });
  useEffect(() => {
    const on = (e: ModuleBatchProgress) => ref.current(e);
    batchListeners.add(on);
    return () => { batchListeners.delete(on); };
  }, []);
}

/** `epoch` augmente à chaque reconnexion : les données affichées sont alors à recharger. */
export const useConnection = create<{ connected: boolean; epoch: number }>(() => ({ connected: false, epoch: 0 }));
let hasConnected = false;

const keyOf = (moduleId: string, instanceId?: string) => `${moduleId}|${instanceId ?? ''}`;

export function connectSocket(): void {
  if (socket) return;
  socket = io({
    path: '/socket.io', transports: ['websocket'], reconnection: true, reconnectionDelayMax: 10_000,
    auth: (cb) => cb({ token: getAccessToken() }),
  });
  socket.on('connect', () => {
    useConnection.setState((s) => ({ connected: true, epoch: hasConnected ? s.epoch + 1 : s.epoch }));
    hasConnected = true;
    for (const r of refs.values()) socket!.emit('subscribe', { moduleId: r.moduleId, instanceId: r.instanceId });
  });
  socket.on('disconnect', () => useConnection.setState({ connected: false }));
  socket.on('event', (e: SystemEvent) => listeners.forEach((fn) => fn(e)));
  // Lots serveur (`metrics.batch`, toutes les ~500 ms) : redistribués un par un, les modules ne voient aucune différence.
  socket.on('metrics.batch', (m: { items?: SystemEvent[] }) => { for (const e of m?.items ?? []) listeners.forEach((fn) => fn(e)); });
  socket.on('system.update.progress', (e: UpdateProgress) => updateListeners.forEach((fn) => fn('progress', e)));
  socket.on('system.update.available', (e: UpdateProgress) => updateListeners.forEach((fn) => fn('available', e)));
  socket.on('system.modules.progress', (e: ModuleBatchProgress) => batchListeners.forEach((fn) => fn(e)));
  socket.on('user-event', (e: UserEvent) => userListeners.forEach((fn) => fn(e)));
  // Jeton expiré (déconnexion serveur) ou refusé : on renouvelle puis on se reconnecte avec le nouveau jeton.
  const renew = async () => { if (await refreshSession()) socket?.connect(); };
  socket.on('auth:expired', renew);
  socket.on('session:lock', (m: { mode: 'kiosk' | 'screen' | null }) => useAuth.setState({ lock: m.mode, ...(m.mode ? {} : { askUnlock: false }) }));
  socket.on('connect_error', (err) => { if (err.message === 'unauthorized') void renew(); });
}

export function disconnectSocket(): void {
  socket?.disconnect();
  socket = null;
  refs.clear();
  hasConnected = false;
  useConnection.setState({ connected: false });
}

/** Abonnement compté : un seul `subscribe` serveur par (module, instance), quel que soit le nombre de composants. */
export function subscribe(moduleId: string, instanceId?: string): () => void {
  const k = keyOf(moduleId, instanceId);
  const cur = refs.get(k);
  if (cur) cur.count++;
  else {
    refs.set(k, { moduleId, instanceId, count: 1 });
    if (socket?.connected) socket.emit('subscribe', { moduleId, instanceId });
  }
  return () => {
    const r = refs.get(k);
    if (!r) return;
    if (--r.count <= 0) {
      refs.delete(k);
      if (socket?.connected) socket.emit('unsubscribe', { moduleId, instanceId });
    }
  };
}

export function onEvent(fn: (e: SystemEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Hook pour les modules : reçoit les événements d'un module (ou d'une instance précise). */
export function useModuleEvents(moduleId: string, instanceId: string | undefined, handler: (e: SystemEvent) => void): void {
  const h = useRef(handler);
  h.current = handler;
  useEffect(() => {
    const off = onEvent((e) => {
      if (e.moduleId !== moduleId) return;
      if (instanceId && e.instanceId !== instanceId) return;
      h.current(e);
    });
    const unsub = subscribe(moduleId, instanceId);
    return () => { off(); unsub(); };
  }, [moduleId, instanceId]);
}

/** Hook pour les modules : événements privés poussés par le serveur vers cet utilisateur (ex. flux de réponse d'un assistant). */
export function useUserEvents(moduleId: string, handler: (e: UserEvent) => void): void {
  const h = useRef(handler);
  h.current = handler;
  useEffect(() => {
    userListeners.add(onUser);
    function onUser(e: UserEvent) { if (e.moduleId === moduleId) h.current(e); }
    return () => { userListeners.delete(onUser); };
  }, [moduleId]);
}

/** Message client → module (permission serveur `realtime:session`) : `module-message` avec accusé. Rejette sur délai ou refus (`code` = erreur serveur). */
export function sendModuleMessage<T = Record<string, unknown>>(moduleId: string, type: string, payload: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!socket?.connected) return reject(Object.assign(new Error('offline'), { code: 'offline' }));
    socket.timeout(timeoutMs).emit('module-message', { moduleId, type, payload }, (err: Error | null, ack: { ok: boolean; error?: string } & Record<string, unknown>) => {
      if (err) return reject(Object.assign(new Error('timeout'), { code: 'timeout' }));
      if (!ack?.ok) return reject(Object.assign(new Error(ack?.error ?? 'failed'), { code: ack?.error ?? 'failed' }));
      resolve(ack as T);
    });
  });
}
