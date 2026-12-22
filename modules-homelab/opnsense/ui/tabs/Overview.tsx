import { useTranslation } from 'react-i18next';
import { HudPanel, Meter, Sparkline } from '@ologicos/sdk';
import { fmtBps, fmtUptime, healthText, statusText, type Sample, type Snapshot } from '../useOpnsense';

export default function Overview({ snapshot: s, samples }: { snapshot: Snapshot; samples: Sample[] }) {
  const { t } = useTranslation('mod:opnsense');
  const stat = (label: string, v: string) => <div><p className="hud-label">{label}</p><p className="text-lg tabular-nums">{v}</p></div>;
  const sys = s.system;
  return (
    <div className="flex flex-col gap-4">
      <HudPanel title={t('title')}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {stat(t('stats.version'), sys.version ?? '—')}
          {stat(t('stats.uptime'), fmtUptime(sys.uptimeSec, t))}
          {stat(t('stats.load'), sys.loadAvg.length ? sys.loadAvg.join(' / ') : '—')}
          {stat(t('stats.temp'), sys.tempC === null ? '—' : `${sys.tempC} °C`)}
          {stat(t('stats.pfStates'), s.pf.states === null ? '—' : String(s.pf.states))}
          {stat(t('stats.rules'), s.counts.rules === null ? '—' : String(s.counts.rules))}
          {stat(t('stats.leases'), s.counts.leases === null ? '—' : String(s.counts.leases))}
          {stat(t('stats.vpn'), s.counts.vpn === null ? '—' : String(s.counts.vpn))}
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <Meter value={sys.cpuPct} label={t('stats.cpu')} />
          <Meter value={sys.mem?.pct ?? null} label={t('stats.mem')} />
          <Meter value={sys.disk?.pct ?? null} label={t('stats.disk')} />
        </div>
      </HudPanel>
      <div className="grid gap-4 md:grid-cols-3">
        <HudPanel title={t('chart.cpu')}><Sparkline values={samples.map((x) => x.cpu)} min={0} max={100} height={72} label={t('chart.cpu')} className={statusText[s.status]} /></HudPanel>
        <HudPanel title={t('chart.wanRx')}>
          <Sparkline values={samples.map((x) => x.rxBps)} min={0} height={72} label={t('chart.wanRx')} className="text-hud-primary" />
          <p className="mt-1 text-xs tabular-nums text-hud-muted">{fmtBps(s.wan?.rxBps, t)}</p>
        </HudPanel>
        <HudPanel title={t('chart.wanTx')}>
          <Sparkline values={samples.map((x) => x.txBps)} min={0} height={72} label={t('chart.wanTx')} className="text-hud-accent" />
          <p className="mt-1 text-xs tabular-nums text-hud-muted">{fmtBps(s.wan?.txBps, t)}</p>
        </HudPanel>
      </div>
      <HudPanel title={t('gateway.title')}>
        {s.gateways.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
          <div className="overflow-x-auto"><table className="w-full text-left text-sm">
            <thead><tr className="hud-label"><th className="py-1 font-normal">{t('gateway.name')}</th><th className="font-normal">{t('gateway.address')}</th><th className="font-normal">{t('gateway.status')}</th><th className="text-right font-normal">{t('gateway.rtt')}</th><th className="text-right font-normal">{t('gateway.jitter')}</th><th className="text-right font-normal">{t('gateway.loss')}</th></tr></thead>
            <tbody>{s.gateways.map((g) => (
              <tr key={g.name} className="border-t border-hud-border/50">
                <td className="py-1">{g.name}</td><td className="text-hud-muted">{g.address ?? '—'}</td>
                <td className={healthText[g.health]}>{t(`gateway.health.${g.health}`)}</td>
                <td className="text-right tabular-nums">{g.rttMs === null ? '—' : `${g.rttMs} ${t('unit.ms')}`}</td>
                <td className="text-right tabular-nums">{g.stddevMs === null ? '—' : `${g.stddevMs} ${t('unit.ms')}`}</td>
                <td className="text-right tabular-nums">{g.lossPct === null ? '—' : `${g.lossPct} %`}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </HudPanel>
    </div>
  );
}
