import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HudPanel, Meter, Sparkline } from '@ologicos/sdk';
import Faceplate from '../components/Faceplate';
import PortPanel from '../components/PortPanel';
import { useEndpoints, fmtBps, fmtC, fmtPct, fmtUptime, fmtW, type Model, type Sample, type Snapshot } from '../useNetworkDevices';

export default function FaceplateTab({ instanceId, snapshot: s, samples, model, canAct, cliEnabled, onChanged }: {
  instanceId: string; snapshot: Snapshot; samples: Sample[]; model: Model | null; canAct: boolean; cliEnabled: boolean; onChanged: () => void;
}) {
  const { t } = useTranslation('mod:network-devices');
  const [sel, setSel] = useState<string | null>(null);
  const port = s.ports.find((p) => p.name === sel) ?? null;
  const endpoints = useEndpoints(instanceId, s.capabilities?.macTable === true);
  const poePct = s.poe?.budgetWatts && s.poe.usedWatts !== null ? (s.poe.usedWatts / s.poe.budgetWatts) * 100 : null;
  const stat = (k: string, v: string, id?: string) => <div className="flex flex-col"><span className="hud-label">{k}</span><b className="tabular-nums" data-testid={id}>{v}</b></div>;
  return (
    <div className="flex flex-col gap-4" data-testid="nd-faceplate-tab">
      {s.status !== 'ok' && s.unavailable.length > 0 && (
        <HudPanel title={t('degraded.title')}>
          <ul className="flex flex-col gap-1 text-sm text-hud-warn" data-testid="nd-degraded">
            {s.unavailable.map((u, i) => <li key={`${u.section}-${i}`}>{t('degraded.item', { section: t(`degraded.section.${u.section.split(':')[0]}`, { defaultValue: u.section }), reason: t(`errors.${u.code}`, { defaultValue: u.code }) })}{u.stage ? ` (${t('degraded.stageLabel')} : ${t(`degraded.stage.${u.stage}`, { defaultValue: u.stage })})` : ''}</li>)}
          </ul>
        </HudPanel>)}
      {s.alerts.length > 0 && (
        <HudPanel title={t('alerts.title')}>
          <ul className="flex flex-col gap-1 text-sm" data-testid="nd-alerts">
            {s.alerts.map((a, i) => <li key={`${a.kind}-${a.id ?? ''}-${i}`} className={a.severity === 'critical' ? 'text-hud-danger' : 'text-hud-warn'}>{t(`alerts.${a.kind}`, { id: a.id ?? '' })}</li>)}
          </ul>
        </HudPanel>)}
      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <Faceplate ports={s.ports} selected={sel} onSelect={setSel} />
          <HudPanel title={t('overview.title')}>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {stat(t('stats.uptime'), fmtUptime(s.uptimeSec, t))}
              {stat(t('stats.ports'), `${s.totals.portsUp} / ${s.totals.portsTotal}`, 'nd-ports-up')}
              {stat(t('stats.cpu'), fmtPct(s.cpuPct))}
              {stat(t('stats.mem'), fmtPct(s.memPct))}
              {stat(t('stats.temp'), fmtC(s.tempC))}
              {stat(t('stats.rx'), fmtBps(s.totals.rxBps))}
              {stat(t('stats.tx'), fmtBps(s.totals.txBps))}
              {s.poe && stat(t('stats.poe'), `${fmtW(s.poe.usedWatts)} / ${fmtW(s.poe.budgetWatts)}`, 'nd-poe-total')}
            </div>
            {s.poe && <div className="mt-3"><Meter value={poePct} warn={90} label={t('stats.poeBudget')} display={fmtW(s.poe.usedWatts)} /></div>}
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <div><p className="hud-label mb-1">{t('stats.traffic')}</p><Sparkline values={samples.map((x) => x.rxBps)} label={t('stats.rx')} className="text-hud-primary" /><Sparkline values={samples.map((x) => x.txBps)} label={t('stats.tx')} className="text-hud-warn" /></div>
              <div><p className="hud-label mb-1">{t('stats.cpu')}</p><Sparkline values={samples.map((x) => x.cpu)} min={0} max={100} label={t('stats.cpu')} className="text-hud-primary" /></div>
            </div>
          </HudPanel>
        </div>
        <PortPanel key={sel ?? 'none'} instanceId={instanceId} port={port} hosts={port ? endpoints.filter((e) => e.port?.toLowerCase() === port.name.toLowerCase()) : []} model={model} canAct={canAct} cliEnabled={cliEnabled} onChanged={onChanged} />
      </div>
    </div>
  );
}
