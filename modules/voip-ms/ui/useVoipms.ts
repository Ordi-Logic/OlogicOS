import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'voip-ms';
export const base = (id: string) => `/api/modules/${MODULE}/${id}`;

export interface Registration { server: string; ip: string; port: number | null; userAgent: string; next: string; transport: string }
export interface SipAccount { account: string; description: string; protocol: 'SIP' | 'IAX2'; deviceType: string; registered: 'yes' | 'no' | 'unknown'; registrations: Registration[] }
export interface Routing { type: string; value: string }
export interface Did { did: string; description: string; routing: Routing; voicemail: string; pop: string; smsEnabled: boolean }
export interface Sms { id: string; date: string; direction: 'in' | 'out'; did: string; contact: string; message: string; media: string[]; segments: number }
export interface Call { uniqueid: string; date: string; direction: 'in' | 'out'; callerid: string; destination: string; account: string; disposition: string; answered: boolean; seconds: number; duration: string; cost: number }
export interface Thread { contact: string; did: string; last: Sms; count: number }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string;
  balance?: { current: number | null; spentToday: number | null; callsToday: number | null; timeToday: number | null; spentTotal: number | null };
  sip: SipAccount[]; dids: Did[];
  counts: { sipTotal: number; sipRegistered: number; dids: number; smsDids: number };
  recentSms: Sms[]; recentCalls: Call[]; unavailable: { section: string; code: string }[];
}

const THROTTLE_MS = 2000;

/** Dernier snapshot, rechargé (throttle 2 s) à chaque événement de l'instance. */
export function useSnapshot(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState(false);
  const alive = useRef(true);
  const last = useRef(0);
  const load = useCallback(async () => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const l = await apiFetch<{ snapshot: Snapshot | null }>(`${base(instanceId)}/latest`);
      if (alive.current) { setSnapshot(l.snapshot); setError(false); }
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);
  useEffect(() => { alive.current = true; setSnapshot(null); setError(false); void load(); return () => { alive.current = false; }; }, [load]);
  useModuleEvents(MODULE, instanceId, () => { if (Date.now() - last.current >= THROTTLE_MS) void load(); });
  const refresh = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST', json: {} }).catch(() => undefined);
    await load();
  }, [instanceId, load]);
  return { snapshot, error, reload: load, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Action serveur : état occupé + code d'erreur (jamais de message brut). */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError(null);
    try { return await fn(); } catch (e) { setError(e instanceof ApiError ? e.message : 'error'); return undefined; } finally { setBusy(false); }
  }, []);
  return { run, busy, error };
}

export const post = <T,>(url: string, json?: unknown) => apiFetch<T>(url, { method: 'POST', json: json ?? {} });
export const errText = (t: TFunction, code: string | null | undefined) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');
export const fmtMoney = (n: number | null | undefined, lang: string) => (n === null || n === undefined ? '—' : n.toLocaleString(lang, { style: 'currency', currency: 'USD' }));
export const fmtPhone = (n: string) => (/^\d{10}$/.test(n) ? `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}` : n);
export const fmtDate = (iso: string, lang: string) => new Date(iso).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' });
export const isLow = (s: Snapshot | null, threshold = 10) => (s?.balance?.current ?? Infinity) < threshold;

const GSM = new Set(Array.from('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà^{}\\[~]|€'));
/** Même règle que le serveur : 160 caractères par segment (GSM-7), 70 en UCS-2. */
export function countSegments(text: string) {
  const chars = Array.from(text);
  const gsm = chars.every((c) => GSM.has(c));
  const per = gsm ? 160 : 70;
  return { length: chars.length, perSegment: per, segments: chars.length ? Math.ceil(chars.length / per) : 0, ucs2: !gsm };
}
export const toNanp = (s: string) => { const d = s.replace(/\D/g, ''); return d.length === 11 && d.startsWith('1') ? d.slice(1) : d; };
export const validNanp = (s: string) => /^[2-9]\d{2}[2-9]\d{6}$/.test(toNanp(s));
export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
