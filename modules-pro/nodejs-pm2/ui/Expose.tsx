// Exposition d'UN projet derrière le reverse proxy (registre d'exposition du cœur, opt-in). Aucun fournisseur nommé.
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, useInstances, useModules } from '@ologicos/sdk';
import { base, errCode, errText, MODULE } from './api';

interface Entry { exposeId: string; label: string; port: number; host: string | null; hostOverride: string | null; subdomain: string | null; domain: string | null; tls: boolean; middlewares: string[]; publicPort: number | null; requested: boolean; canManage: boolean }

export default function Expose({ instanceId, app, canAct }: { instanceId: string; app: string; canAct: boolean }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const [entry, setEntry] = useState<Entry | null | undefined>(undefined);
  const [form, setForm] = useState({ subdomain: '', domain: '', host: '', tls: true });
  const [err, setErr] = useState<string | null>(null);
  const { data: modules = [] } = useModules();
  const { data: instances = [] } = useInstances();
  const hasProxy = instances.some((i) => (modules.find((m) => m.id === i.moduleId)?.manifest?.permissions as string[] | undefined)?.includes('exposure:read'));

  const load = useCallback(async () => {
    try {
      await apiFetch(`${base(instanceId)}/exposures`);
      const all = await apiFetch<Entry[]>(`/api/exposure?moduleId=${MODULE}&instanceId=${encodeURIComponent(instanceId)}`);
      const found = all.find((x) => x.label === app) ?? null;
      setEntry(found);
      if (found) setForm({ subdomain: found.subdomain ?? '', domain: found.domain ?? '', host: found.hostOverride ?? '', tls: found.tls });
    } catch (e) { setErr(errCode(e)); setEntry(null); }
  }, [instanceId, app]);
  useEffect(() => { void load(); }, [load]);

  const save = async (enabled: boolean) => {
    if (!entry) return;
    setErr(null);
    try {
      await apiFetch(`/api/exposure/${MODULE}/${encodeURIComponent(instanceId)}/${entry.exposeId}`, {
        method: 'PUT', json: { enabled, subdomain: form.subdomain || null, domain: form.domain || null, host: form.host || null, tls: form.tls, middlewares: entry.middlewares, publicPort: entry.publicPort },
      });
    } catch (e) { setErr(errCode(e)); }
    await load();
  };
  const field = (k: 'subdomain' | 'domain' | 'host', placeholder = '') => (
    <label className="flex flex-col gap-1"><span className="hud-label">{t(`expose.${k}`)}</span>
      <input className={inputClass} data-testid={`pm-expose-${k}`} value={form[k]} placeholder={placeholder} disabled={!canAct || !entry?.canManage} onChange={(e) => setForm((c) => ({ ...c, [k]: e.target.value }))} /></label>);

  if (entry === undefined) return null;
  return (
    <section className="flex flex-col gap-2 rounded border border-hud-border p-3 text-sm" aria-label={t('expose.title')}>
      <h3 className="text-hud-primary">{t('expose.title')}</h3>
      {err && <p role="alert" className="text-hud-danger">{errText(t, err)}</p>}
      {!entry ? <p className="text-hud-muted">{t('expose.unavailable')}</p> : <>
        <p role="status" className={entry.requested ? 'text-hud-ok' : 'text-hud-muted'}>{t(entry.requested ? 'expose.on' : 'expose.off', { port: entry.port })}</p>
        {!hasProxy && <p className="text-hud-warn">{t('expose.noProxy')}</p>}
        <div className="grid grid-cols-3 gap-2">{field('subdomain')}{field('domain', t('expose.defaultDomain'))}{field('host', entry.host ?? '')}</div>
        {!entry.host && !form.host && <p className="text-hud-warn">{t('expose.hostMissing')}</p>}
        <label className="flex items-center gap-2"><input type="checkbox" checked={form.tls} disabled={!canAct || !entry.canManage} onChange={(e) => setForm((c) => ({ ...c, tls: e.target.checked }))} />{t('expose.tls')}</label>
        <div className="flex gap-2">
          <Button variant="primary" data-testid="pm-expose-on" disabled={!canAct || !entry.canManage} onClick={() => void save(true)}>{t(entry.requested ? 'expose.update' : 'expose.enable')}</Button>
          {entry.requested && <Button disabled={!canAct || !entry.canManage} onClick={() => void save(false)}>{t('expose.disable')}</Button>}
        </div>
      </>}
    </section>
  );
}
