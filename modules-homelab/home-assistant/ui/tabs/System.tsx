import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import { base, errText, post, type HA } from '../useHomeAssistant';

interface Backup { id: string; name: string; date: string | null; size: number | null }
interface Auto { entityId: string; name: string; state: string; lastTriggered: string | null }
interface Check { valid: boolean; errors: { section: string; error: string }[] }

/** Système : vérification de configuration, redémarrage, sauvegardes, automations et scripts. */
export default function System({ instanceId, ha }: { instanceId: string; ha: HA }) {
  const { t, i18n } = useTranslation('mod:home-assistant');
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [autos, setAutos] = useState<{ automations: Auto[]; scripts: Auto[] } | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [b, a] = await Promise.allSettled([apiFetch<{ backups: Backup[] }>(`${base(instanceId)}/backups`), apiFetch<{ automations: Auto[]; scripts: Auto[] }>(`${base(instanceId)}/automations`)]);
    setBackups(b.status === 'fulfilled' ? b.value.backups : []);
    setAutos(a.status === 'fulfilled' ? a.value : { automations: [], scripts: [] });
  }, [instanceId]);
  useEffect(() => { void load(); }, [load]);

  const run = async (fn: () => Promise<void>, okMsg?: string) => {
    setBusy(true); setError(null); setNotice(null);
    try { await fn(); if (okMsg) setNotice(okMsg); } catch (e) { setError(e instanceof Error ? e.message : 'error'); } finally { setBusy(false); }
  };
  const date = (d: string | null) => (d ? new Date(d).toLocaleString(i18n.language) : '—');
  const off = !ha.canAct || busy;

  return (
    <div className="flex flex-col gap-4" data-testid="ha-system">
      <HudPanel title={t('system.config')}>
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={off} onClick={() => void run(async () => setCheck(await post<Check>(`${base(instanceId)}/system/check-config`)))}>{t('system.checkConfig')}</Button>
          <Button disabled={off} onClick={() => { if (window.confirm(t('system.confirmRestart'))) void run(async () => { await post(`${base(instanceId)}/system/restart`); }, t('system.restarting')); }}>{t('system.restart')}</Button>
          {check && <span role="status" className={check.valid ? 'text-sm text-hud-ok' : 'text-sm text-hud-danger'}>{check.valid ? t('system.configOk') : t('system.configInvalid')}</span>}
        </div>
        {check && !check.valid && <ul className="mt-2 text-xs text-hud-danger">{check.errors.map((e) => <li key={e.section}>{e.section}: {e.error}</li>)}</ul>}
      </HudPanel>

      <HudPanel title={t('system.backups')}>
        <Button disabled={off} onClick={() => void run(async () => { await post(`${base(instanceId)}/backups`); await load(); }, t('system.backupStarted'))}>{t('system.createBackup')}</Button>
        {backups && backups.length === 0 && <p className="mt-2 text-sm text-hud-muted">{t('system.noBackups')}</p>}
        <ul className="mt-2 text-sm">{(backups ?? []).slice(0, 10).map((b) => <li key={b.id} className="flex gap-3"><span>{b.name || b.id}</span><span className="text-hud-muted">{date(b.date)}</span></li>)}</ul>
      </HudPanel>

      {autos && (['automations', 'scripts'] as const).map((k) => (
        <HudPanel key={k} title={t(`system.${k}`)}>
          {autos[k].length === 0 ? <p className="text-sm text-hud-muted">{t('noResult')}</p> : (
            <ul className="flex flex-col gap-1 text-sm">
              {autos[k].map((a) => (
                <li key={a.entityId} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{a.name}</span>
                  <span className="text-xs text-hud-muted">{k === 'automations' ? t(`states.${a.state}`, { defaultValue: a.state }) : ''} {a.lastTriggered ? date(a.lastTriggered) : ''}</span>
                  {k === 'automations' ? (<>
                    <Button disabled={off} onClick={() => void run(async () => { await post(`${base(instanceId)}/automations/${a.entityId}`, { action: a.state === 'on' ? 'disable' : 'enable' }); await load(); })}>{t(a.state === 'on' ? 'system.disable' : 'system.enable')}</Button>
                    <Button disabled={off} onClick={() => { if (window.confirm(t('actions.confirmScript', { name: a.name }))) void run(async () => { await post(`${base(instanceId)}/automations/${a.entityId}`, { action: 'trigger' }); }, t('scenes.launched', { name: a.name })); }}>{t('system.trigger')}</Button>
                  </>) : <Button disabled={off} onClick={() => { if (window.confirm(t('actions.confirmScript', { name: a.name }))) void run(async () => { await post(`${base(instanceId)}/automations/${a.entityId}`, { action: 'run' }); }, t('scenes.launched', { name: a.name })); }}>{t('system.run')}</Button>}
                </li>))}
            </ul>)}
        </HudPanel>))}
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
    </div>
  );
}
