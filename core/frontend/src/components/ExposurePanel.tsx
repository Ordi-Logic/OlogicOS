// Opt-in « Exposer via reverse proxy » d'une instance (registre d'exposition du cœur). Générique : aucun fournisseur nommé.
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError } from '../auth/session';
import { useInstances, useModules } from '../sdk/data';
import { HudPanel, inputClass } from './ui';

interface Entry { moduleId: string; instanceId: string; exposeId: string; label?: string | { fr: string; en: string }; protocol: string; port: number | null; subdomain: string | null; domain?: string | null; tls: boolean; middlewares: string[]; requested: boolean; canManage: boolean; host: string | null; hosts?: string[]; nodeCount?: number; hostOverride: string | null; publicPort: number | null }

export function ExposurePanel({ moduleId, instanceId, canWrite }: { moduleId: string; instanceId: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [err, setErr] = useState<string | null>(null);
  // Section proposée seulement s'il existe une instance d'un fournisseur de reverse proxy (module lisant le registre d'exposition).
  const { data: modules = [] } = useModules();
  const { data: instances = [] } = useInstances();
  const providers = new Set(modules.filter((m) => (m.manifest?.permissions as string[] | undefined)?.includes('exposure:read')).map((m) => m.id));
  const hasProvider = instances.some((i) => providers.has(i.moduleId));
  const load = useCallback(() => apiFetch<Entry[]>(`/api/exposure?moduleId=${moduleId}&instanceId=${instanceId}`).then(setEntries).catch(() => setEntries([])), [moduleId, instanceId]);
  useEffect(() => { void load(); }, [load]);

  const save = async (x: Entry, patch: Partial<{ enabled: boolean; subdomain: string; host: string; publicPort: number | null }>) => {
    setErr(null);
    try {
      await apiFetch(`/api/exposure/${moduleId}/${instanceId}/${x.exposeId}`, { method: 'PUT', json: { enabled: x.requested, subdomain: x.subdomain, domain: x.domain ?? null, tls: x.tls, middlewares: x.middlewares, host: x.hostOverride, publicPort: x.publicPort, ...patch } });
    } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); }
    await load();
  };

  if (!entries.length || !hasProvider) return null;
  return (
    <HudPanel title={t('exposure.title')} collapsible defaultOpen={false} className="mb-3 shrink-0 [&>div]:overflow-visible">
      <div className="space-y-2">
      {entries.map((x) => (
        <div key={x.exposeId} className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex flex-1 items-center gap-2">
            <input type="checkbox" checked={x.requested} disabled={!canWrite || !x.canManage} onChange={(e) => void save(x, { enabled: e.target.checked })} />
            {entries.length > 1 && typeof x.label === 'string' && <strong>{x.label}</strong>}
            {t('exposure.enable', { protocol: x.protocol, port: x.port ?? '?' })}
          </label>
          {x.protocol === 'tcp' || x.protocol === 'udp' ? (
            <input className={`${inputClass} w-32`} type="number" min={1} max={65535} aria-label={t('exposure.publicPort')} placeholder={t('exposure.publicPort')} defaultValue={x.publicPort ?? ''} disabled={!canWrite || !x.canManage}
              onBlur={(e) => { const n = e.target.value ? Number(e.target.value) : null; if (n !== x.publicPort) void save(x, { publicPort: n }); }} />
          ) : (
            <input className={`${inputClass} w-44`} aria-label={t('exposure.subdomain')} placeholder={t('exposure.subdomain')} defaultValue={x.subdomain ?? ''} disabled={!canWrite || !x.canManage}
              onBlur={(e) => { if (e.target.value !== (x.subdomain ?? '')) void save(x, { subdomain: e.target.value }); }} />
          )}
          <input className={`${inputClass} w-44`} aria-label={t('exposure.host')} placeholder={x.hostOverride ? t('exposure.host') : (x.hosts?.join(', ') || t('exposure.host'))} defaultValue={x.hostOverride ?? ''} disabled={!canWrite || !x.canManage}
            onBlur={(e) => { if (e.target.value !== (x.hostOverride ?? '')) void save(x, { host: e.target.value }); }} />
        </div>
      ))}
      {entries.some((x) => x.requested && !x.host) && <p role="alert" className="text-sm text-hud-warn">{t('exposure.hostMissing')}</p>}
      {entries.some((x) => x.requested && x.host && (x.hosts?.length ?? 1) < (x.nodeCount ?? 1)) && <p role="alert" className="text-sm text-hud-warn">{t('exposure.hostPartial')}</p>}
      <p className="text-xs text-hud-muted">{t('exposure.hint')}</p>
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      </div>
    </HudPanel>
  );
}
