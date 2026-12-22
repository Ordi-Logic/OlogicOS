import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import { base, errText, fmtPct, fmtUptime, useAction, type Snapshot } from '../useCme';

/** Informations système du contrôleur (snapshot) + diagnostics lus en direct (sysinfo, aperçu de la run-config, secrets masqués). */
export default function Console({ instanceId, snapshot, canAct }: { instanceId: string; snapshot: Snapshot; canAct: boolean }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const [out, setOut] = useState<{ sysinfo: string; runConfig: string | null; runConfigError: string | null } | null>(null);
  const load = useAction();
  const c = snapshot.controller;
  const row = (k: string, v: string | number | null | undefined) => <><dt className="text-hud-muted">{k}</dt><dd className="tabular-nums">{v === null || v === undefined || v === '' ? '—' : v}</dd></>;
  return (
    <div className="flex flex-col gap-4" data-testid="cme-console">
      <HudPanel title={t('console.controller')}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {row(t('console.controller'), c.name)}{row(t('console.ip'), c.ip)}{row(t('header.master'), c.masterAp)}{row(t('console.version'), c.aireosVersion)}
          {row(t('stats.uptime'), fmtUptime(c.uptimeSec, t))}{row(t('stats.cpu'), fmtPct(c.cpuPct))}{row(t('stats.mem'), fmtPct(c.memPct))}{row(t('console.country'), c.country)}
          {row(t('stats.aps'), `${c.apsRegistered}/${c.apsConfigured}`)}{row(t('stats.clients'), c.clientsTotal)}{row(t('console.wlans'), c.wlansTotal)}
        </dl>
        {snapshot.unavailable.length > 0 && <ul className="mt-2 text-xs text-hud-warn">{snapshot.unavailable.map((u) => <li key={u.section}>{u.section} — {errText(t, u.code)}</li>)}</ul>}
      </HudPanel>
      <div className="flex flex-wrap items-center gap-2">
        <Button data-testid="cme-console-load" disabled={!canAct || load.busy} onClick={() => void load.run(() => apiFetch<{ sysinfo: string; runConfig: string | null; runConfigError: string | null }>(`${base(instanceId)}/console`)).then((r) => { if (r) setOut(r); })}>{load.busy ? t('loading') : out ? t('console.reload') : t('console.load')}</Button>
        {!canAct && <span className="text-xs text-hud-muted">{t('console.readOnly')}</span>}
        {load.error && <span role="alert" className="text-sm text-hud-danger">{errText(t, load.error)}</span>}
      </div>
      {out && (
        <>
          <HudPanel title={t('console.sysinfo')}><pre className="max-h-72 overflow-auto whitespace-pre text-xs text-hud-text" tabIndex={0} data-testid="cme-sysinfo">{out.sysinfo}</pre></HudPanel>
          <HudPanel title={t('console.runConfig')}>
            <p className="mb-2 text-xs text-hud-muted">{t('console.masked')}</p>
            {out.runConfig === null ? <p className="text-sm text-hud-warn">{t('console.unavailable', { reason: errText(t, out.runConfigError ?? 'error') })}</p>
              : <pre className="max-h-[50vh] overflow-auto whitespace-pre text-xs text-hud-text" tabIndex={0} data-testid="cme-runconfig">{out.runConfig}</pre>}
          </HudPanel>
        </>)}
    </div>
  );
}
