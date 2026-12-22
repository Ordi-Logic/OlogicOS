import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';
import type { SwarmInfo } from './swarm/useSwarm';

export const MODULE = 'docker-manager';
export const API = `/api/modules/${MODULE}`;
export const base = (id: string) => `${API}/${encodeURIComponent(id)}`;
export const ctrBase = (id: string, cid: string) => `${base(id)}/containers/${encodeURIComponent(cid)}`;

export type Health = 'healthy' | 'unhealthy' | 'starting' | 'none';
export interface Port { ip: string | null; hostPort: number | null; containerPort: number; proto: string }
export interface Ctr {
  id: string; shortId: string; name: string; image: string; tag: string | null; state: string; status: string; health: Health; restartCount: number; restartPolicy?: string;
  stack: string; service: string | null; ports: Port[]; networks: { name: string; ip: string | null }[]; mounts: { type: string; name: string | null; source: string | null; destination: string; rw: boolean }[];
  cpuPct: number | null; memUsed: number | null; memLimit: number | null; memPct: number | null; netRx: number | null; netTx: number | null; blkRead: number | null; blkWrite: number | null;
}
export interface Stack { name: string; total: number; running: number; stopped: number; unhealthy: number; containerIds: string[]; services: string[] }
export interface Img { id: string; shortId: string; tags: string[]; size: number; created: string | null; dangling: boolean; unused: boolean }
export interface Vol { name: string; driver: string; mountpoint: string | null; unused: boolean }
export interface Net { id: string; shortId: string; name: string; driver: string; scope: string; internal: boolean; subnets: string[]; builtin: boolean }
export interface Engine { version: string | null; apiVersion: string | null; os: string | null; osType: string | null; arch: string | null; kernel: string | null; storageDriver: string | null; cpus: number | null; memTotal: number | null; name: string | null }
export interface Counts { total: number; running: number; exited: number; paused: number; restarting: number; dead: number; created: number; unhealthy: number }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; engine: Engine | null; counts: Counts | null; stackCount: number; stacks: Stack[]; containers: Ctr[];
  usage: { cpuPct: number; memUsed: number; netRx: number; netTx: number } | null; images: Img[]; volumes: Vol[]; networks: Net[]; partial?: boolean; swarm?: SwarmInfo | null;
}

const THROTTLE_MS = 2000;

/** Dernier snapshot de l'hôte ; rechargé sur les événements `metrics` / `container-action`. */
export function useDocker(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState(false);
  const alive = useRef(true);
  const last = useRef(0);

  const load = useCallback(async () => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const s = await apiFetch<Snapshot>(`${base(instanceId)}/snapshot`);
      if (!alive.current) return;
      setSnapshot(s); setError(false);
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);

  useEffect(() => {
    alive.current = true; setSnapshot(null); setError(false);
    void load();
    return () => { alive.current = false; };
  }, [load]);
  useModuleEvents(MODULE, instanceId, (e) => {
    if (e.type !== `${MODULE}.metrics` && e.type !== `${MODULE}.container-action`) return;
    if (Date.now() - last.current >= THROTTLE_MS) void load();
  });
  return { snapshot, error, reload: load, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Exécute une action serveur ; expose l'état occupé et le code d'erreur (jamais de message brut). */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError(null);
    try { return await fn(); } catch (e) { setError(e instanceof ApiError ? e.message : 'error'); return undefined; } finally { setBusy(false); }
  }, []);
  return { run, busy, error, clear: () => setError(null) };
}
export const post = <T,>(url: string, json?: unknown) => apiFetch<T>(url, { method: 'POST', json: json ?? {} });

export const errText = (t: TFunction, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');

export function fmtBytes(n: number | null | undefined) {
  if (n === null || n === undefined) return '—';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB']; let v = n; let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}
export const fmtPct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v)} %`);

export type Filter = 'all' | 'active' | 'stopped' | 'unhealthy';
export const matchesFilter = (c: Ctr, f: Filter) => (f === 'all' ? true : f === 'active' ? c.state === 'running' || c.state === 'restarting' || c.state === 'paused' : f === 'stopped' ? c.state === 'exited' || c.state === 'dead' || c.state === 'created' : c.health === 'unhealthy');
export const matchesQuery = (c: Ctr, q: string) => { const s = q.trim().toLowerCase(); return !s || [c.name, c.image, c.stack, c.service ?? ''].some((x) => x.toLowerCase().includes(s)); };

export const stateTone = (c: Pick<Ctr, 'state' | 'health'>) => (c.health === 'unhealthy' || c.state === 'dead' ? 'text-hud-danger' : c.state === 'running' ? (c.health === 'starting' ? 'text-hud-warn' : 'text-hud-ok') : c.state === 'restarting' || c.state === 'paused' ? 'text-hud-warn' : 'text-hud-muted');

export type Level = 'error' | 'warn' | 'info';
const ERR = /\b(error|err|fatal|panic|critical|exception|fail(?:ed|ure)?)\b/i;
const WARN = /\b(warn(?:ing)?)\b/i;
/** Niveau d'une ligne de log (heuristique sur le texte ; stderr seul n'implique pas une erreur). */
export const levelOf = (text: string): Level => (ERR.test(text) ? 'error' : WARN.test(text) ? 'warn' : 'info');
export const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\r/g;

/** Lien http(s) vers un port publié : uniquement pour un hôte connu et un port publié (pas de protocole arbitraire). */
export function portLink(host: string | undefined, p: Port): string | null {
  if (!host || !p.hostPort || p.proto !== 'tcp' || !/^[A-Za-z0-9.-]{1,253}$/.test(host)) return null;
  return `${[443, 8443].includes(p.hostPort) ? 'https' : 'http'}://${host}:${p.hostPort}`;
}

// ── Déploiement ──────────────────────────────────────────────────────────────────────────
export interface TemplateVar { key: string; label: { fr: string; en: string }; default: string; isSecret: boolean; required: boolean }
export interface DeployTemplate { id: string; icon: string; name: { fr: string; en: string }; description: { fr: string; en: string }; composeYaml: string; variables: TemplateVar[]; requiresDockerSocket?: boolean }
export interface DeployProgress {
  deployId: string; instanceId: string; kind: 'container' | 'stack'; target: string; phase: string; service?: string; pct?: number; network?: string; volume?: string;
  layers?: { id: string; status: string; pct: number }[]; line?: string; ok?: boolean; code?: string; unchanged?: boolean; state?: string;
}
export interface ValidateResult { ok: boolean; errors: { code: string; detail: unknown }[]; warnings: { code: string; detail: unknown }[]; services: { name: string; image: string }[]; ports: { service: string; hostPort: number; containerPort: number; protocol: string }[] }
export interface EnvRow { key: string; value: string; isSecret: boolean }

/** Texte `.env` → variables (commentaires et lignes vides ignorés). Les clés sensibles sont marquées secrètes ; le serveur le re-vérifie. */
export function parseEnvText(text: string, secrets: Set<string> = new Set()): EnvRow[] {
  const out: EnvRow[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    const i = l.indexOf('=');
    if (i <= 0) continue;
    const key = l.slice(0, i).trim().replace(/^export\s+/, '');
    let value = l.slice(i + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    out.push({ key, value, isSecret: secrets.has(key) || /(PASSWORD|PASSWD|SECRET|TOKEN|KEY|CREDENTIAL)/i.test(key) });
  }
  return out;
}

export function randomSecret(len = 24): string {
  const a = new Uint8Array(len); crypto.getRandomValues(a);
  return Array.from(a, (b) => 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 56]).join('');
}
