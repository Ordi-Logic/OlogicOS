import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useAuthRole, useModuleEvents } from '@ologicos/sdk';

export const MODULE = 'home-assistant';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export type Attrs = Record<string, unknown> & {
  friendly_name?: string; unit_of_measurement?: string; device_class?: string; brightness?: number; temperature?: number; current_temperature?: number;
  hvac_modes?: string[]; hvac_action?: string; min_temp?: number; max_temp?: number; target_temp_step?: number; current_position?: number;
};
export interface Entity { entityId: string; domain: string; state: string; attributes: Attrs; lastChanged: string | null; area: string | null }
export type Category = 'energy' | 'climate' | 'rack-power' | 'security' | 'quick-actions';
export const CATEGORIES: Category[] = ['energy', 'climate', 'rack-power', 'security', 'quick-actions'];
export interface Pin { entityId: string; label: string; category: Category; order: number; entity: Entity | null }
export type ConnState = 'idle' | 'connecting' | 'authenticating' | 'syncing' | 'live' | 'reconnecting' | 'auth_failed' | 'closed' | 'disabled';
export interface Connection { state: ConnState; since: number; haVersion: string | null; entities: number; truncated: number; error: string | null }
export interface StateResp { instanceId: string; connection: Connection; pinned: Pin[]; areas: string[] }
export interface EntityPage { total: number; items: Entity[] }

const TOGGLE_DOMAINS = new Set(['switch', 'light', 'input_boolean']);
const OPTIMISTIC_MS = 6000;
const AFTER_ACTION_MS = 700;

export const errText = (t: TFunction, code: string | null | undefined) => (code ? t(`errors.${code}`, { defaultValue: t('errors.error') }) : '');
export const nameOf = (e: Entity, label?: string) => label || e.attributes.friendly_name || e.entityId;

export const numeric = (e: Entity): number | null => {
  if (e.state === '' || e.state === 'unknown' || e.state === 'unavailable') return null;
  const n = Number(e.state);
  return Number.isFinite(n) ? n : null;
};
export const unavailable = (e: Entity) => e.state === 'unavailable' || e.state === 'unknown';

/** Puissance en watts (W, kW, mW) ; null si le capteur n'est pas une puissance exploitable. */
export function watts(e: Entity): number | null {
  const n = numeric(e);
  const f = ({ W: 1, kW: 1000, mW: 0.001 } as Record<string, number>)[String(e.attributes.unit_of_measurement)];
  return n === null || !f ? null : n * f;
}

export function stateLabel(t: TFunction, e: Entity): string {
  return t(`states.${e.state}`, { defaultValue: t(`hvac.${e.state}`, { defaultValue: e.state }) });
}
export function fmtValue(t: TFunction, e: Entity, lang: string): string {
  const n = numeric(e);
  const unit = e.attributes.unit_of_measurement;
  if (n !== null && unit) return `${n.toLocaleString(lang, { maximumFractionDigits: 1 })} ${unit}`;
  if (n !== null && e.domain === 'sensor') return n.toLocaleString(lang, { maximumFractionDigits: 2 });
  return stateLabel(t, e);
}
export const fmtWatts = (w: number, lang: string) => (Math.abs(w) >= 1000 ? `${(w / 1000).toLocaleString(lang, { maximumFractionDigits: 2 })} kW` : `${w.toLocaleString(lang, { maximumFractionDigits: 0 })} W`);

interface Live { entity: Entity; at: number }

/**
 * État temps réel d'une instance : instantané initial (`/state`) puis événements `home-assistant.entity_changed` poussés par le
 * serveur (aucun polling). Les entités épinglées sont les seules à diffuser des événements ; les listes ailleurs se rechargent
 * après une action (`tick`).
 */
export function useHA(instanceId: string | undefined) {
  const [state, setState] = useState<StateResp | null>(null);
  const [error, setError] = useState(false);
  const [loadedAt, setLoadedAt] = useState(0);
  const [live, setLive] = useState<Record<string, Live>>({});
  const [optimistic, setOptimistic] = useState<Record<string, string>>({});
  const [connOverride, setConnOverride] = useState<ConnState | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [tick, setTick] = useState(0);
  const alive = useRef(true);
  const timers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const canAct = useAuthRole(['admin', 'operator']);

  const later = (fn: () => void, ms: number) => { const h = setTimeout(() => { timers.current.delete(h); if (alive.current) fn(); }, ms); timers.current.add(h); };

  const reload = useCallback(async () => {
    if (!instanceId) return;
    const started = Date.now();
    try {
      const s = await apiFetch<StateResp>(`${base(instanceId)}/state`);
      if (!alive.current) return;
      setState(s); setError(false); setLoadedAt(started); setConnOverride(null);
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);

  useEffect(() => {
    alive.current = true;
    setState(null); setError(false); setLive({}); setOptimistic({}); setConnOverride(null);
    void reload();
    const pending = timers.current;
    return () => { alive.current = false; pending.forEach(clearTimeout); pending.clear(); };
  }, [reload]);

  useModuleEvents(MODULE, instanceId, (e) => {
    if (e.type === 'home-assistant.entity_changed') {
      const p = e.payload as { entityId?: string; domain?: string; state?: string | null; attributes?: Attrs; area?: string | null; lastChanged?: string | null; removed?: boolean };
      if (!p.entityId || p.removed || typeof p.state !== 'string') return;
      const entity: Entity = { entityId: p.entityId, domain: p.domain ?? p.entityId.split('.')[0], state: p.state, attributes: p.attributes ?? {}, lastChanged: p.lastChanged ?? null, area: p.area ?? null };
      setLive((cur) => ({ ...cur, [entity.entityId]: { entity, at: Date.now() } }));
      setOptimistic((cur) => { if (!(entity.entityId in cur)) return cur; const { [entity.entityId]: _drop, ...rest } = cur; return rest; });
    } else if (e.type === 'home-assistant.connection_lost') setConnOverride('reconnecting');
    else if (e.type === 'home-assistant.connection_restored') void reload();
  });

  /** Entité à afficher : événement plus récent que le chargement, puis état optimiste d'une commande en cours. */
  const view = useCallback((e: Entity, at = loadedAt): Entity => {
    const l = live[e.entityId];
    let r = l && l.at > at ? l.entity : e;
    const o = optimistic[e.entityId];
    if (o !== undefined) r = { ...r, state: o };
    return r;
  }, [live, optimistic, loadedAt]);

  /** Appelle un service ; commutateurs : retour d'état optimiste confirmé (ou annulé) par l'événement serveur. */
  const act = useCallback(async (entity: Entity, service: string, data?: Record<string, unknown>): Promise<boolean> => {
    if (!instanceId || !canAct) return false;
    const id = entity.entityId;
    setActionError(null); setBusy((b) => ({ ...b, [id]: true }));
    if (TOGGLE_DOMAINS.has(entity.domain)) {
      const next = service === 'toggle' ? (entity.state === 'on' ? 'off' : 'on') : service === 'turn_on' ? 'on' : 'off';
      setOptimistic((o) => ({ ...o, [id]: next }));
      later(() => setOptimistic((o) => { const { [id]: _d, ...rest } = o; return rest; }), OPTIMISTIC_MS);
    }
    try {
      await apiFetch(`${base(instanceId)}/services/${entity.domain}/${service}`, { method: 'POST', json: { entityId: id, ...(data ? { data } : {}) } });
      later(() => setTick((n) => n + 1), AFTER_ACTION_MS);
      return true;
    } catch (e) {
      setOptimistic((o) => { const { [id]: _d, ...rest } = o; return rest; });
      setActionError(e instanceof ApiError ? e.message : 'error');
      return false;
    } finally { if (alive.current) setBusy((b) => ({ ...b, [id]: false })); }
  }, [instanceId, canAct]);

  const connection: Connection | null = state ? { ...state.connection, state: connOverride ?? state.connection.state } : null;
  return { state, connection, error, reload, view, act, busy, actionError, clearActionError: () => setActionError(null), canAct, tick, loadedAt };
}

/** Liste paginée d'entités (cache serveur alimenté par le WebSocket). Se recharge quand `tick` change (après une action). */
export function useEntities(instanceId: string | undefined, params: { domain?: string; area?: string; q?: string; limit?: number; offset?: number }, tick = 0) {
  const [page, setPage] = useState<EntityPage | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const [error, setError] = useState(false);
  const key = JSON.stringify(params);
  useEffect(() => {
    if (!instanceId) return undefined;
    let ok = true;
    const started = Date.now();
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString();
    apiFetch<EntityPage>(`${base(instanceId)}/entities${qs ? `?${qs}` : ''}`)
      .then((p) => { if (ok) { setPage(p); setLoadedAt(started); setError(false); } })
      .catch(() => { if (ok) setError(true); });
    return () => { ok = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instanceId, key, tick]);
  return { page, loadedAt, error };
}

export const post = <T,>(url: string, json?: unknown) => apiFetch<T>(url, { method: 'POST', json: json ?? {} });
export const del = <T,>(url: string) => apiFetch<T>(url, { method: 'DELETE' });
export const put = <T,>(url: string, json: unknown) => apiFetch<T>(url, { method: 'PUT', json });

export const connClass: Record<ConnState, string> = {
  live: 'text-hud-ok', connecting: 'text-hud-warn', authenticating: 'text-hud-warn', syncing: 'text-hud-warn', reconnecting: 'text-hud-warn',
  auth_failed: 'text-hud-danger', closed: 'text-hud-muted', disabled: 'text-hud-muted', idle: 'text-hud-muted',
};

export type HA = ReturnType<typeof useHA>;

// ── Mises à jour, sauvegardes, système, automations ──────────────────────────────────────────────
export interface UpdateItem {
  entityId: string; title: string; installed: string | null; latest: string | null; available: boolean; skipped: string | null;
  releaseUrl: string | null; releaseSummary: string | null; inProgress: boolean; progress: number | null; canInstall: boolean; supportsBackup: boolean;
}
export interface UpdatesResp { updates: UpdateItem[]; count: number }
const POLL_WHILE_INSTALLING_MS = 5000;

/** Mises à jour de l'instance (cache serveur, aucun appel à Home Assistant). Rechargé sur événement, et toutes les 5 s pendant une installation. */
export function useUpdates(instanceId: string | undefined) {
  const [data, setData] = useState<UpdatesResp | null>(null);
  const [error, setError] = useState(false);
  const alive = useRef(true);
  const reload = useCallback(async () => {
    if (!instanceId) return;
    try { const r = await apiFetch<UpdatesResp>(`${base(instanceId)}/updates`); if (alive.current) { setData(r); setError(false); } } catch { if (alive.current) setError(true); }
  }, [instanceId]);
  useEffect(() => { alive.current = true; setData(null); void reload(); return () => { alive.current = false; }; }, [reload]);
  useModuleEvents(MODULE, instanceId, (e) => { if (e.type.startsWith('home-assistant.update.') || e.type === 'home-assistant.connection_restored') void reload(); });
  const installing = !!data?.updates?.some((u) => u.inProgress);
  useEffect(() => {
    if (!installing) return undefined;
    const h = setInterval(() => void reload(), POLL_WHILE_INSTALLING_MS);
    return () => clearInterval(h);
  }, [installing, reload]);
  return { data, error, reload, count: data?.count ?? 0 };
}
export type Updates = ReturnType<typeof useUpdates>;
