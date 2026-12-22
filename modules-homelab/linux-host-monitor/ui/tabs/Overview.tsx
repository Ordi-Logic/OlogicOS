import { useTranslation } from 'react-i18next';
import { Meter, Sparkline } from '@ologicos/sdk';
import { fmtBytes, fmtPct, fmtRate, type Sample, type Snapshot } from '../useHost';

export default function Overview({ snapshot: s, samples }: { snapshot: Snapshot; samples: Sample[] }) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const th = 'px-2 py-1 text-left text-xs font-normal text-hud-muted';
  const td = 'px-2 py-1 tabular-nums';
  const spark = (key: 'cpu' | 'mem' | 'load1', label: string, max?: number) => (
    <div className="rounded border border-hud-border/60 p-2"><div className="mb-1 text-xs text-hud-muted">{label}</div><Sparkline className="text-hud-primary" label={label} values={samples.map((x) => x[key])} min={0} max={max} /></div>);
  return (
    <div className="flex flex-col gap-4" data-testid="lhm-overview">
      <div className="grid gap-3 md:grid-cols-3">
        <div className="flex flex-col gap-1"><Meter label={t('meters.cpu')} value={s.cpu.usagePct} />
          <p className="text-xs text-hud-muted" data-testid="lhm-cpu-detail">{s.cpu.model ?? '—'} · {t('overview.cores', { count: s.cpu.cores ?? 0 })}</p>
          <p className="text-xs text-hud-muted">{t('overview.cpuSplit', { user: fmtPct(s.cpu.user), system: fmtPct(s.cpu.system), iowait: fmtPct(s.cpu.iowait), idle: fmtPct(s.cpu.idle) })}</p>
          <p className="text-xs text-hud-muted" data-testid="lhm-load">{t('overview.load', { l1: s.cpu.load?.[0] ?? '—', l5: s.cpu.load?.[1] ?? '—', l15: s.cpu.load?.[2] ?? '—' })}</p></div>
        <div className="flex flex-col gap-1"><Meter label={t('meters.ram')} value={s.mem.usedPct} display={`${fmtBytes(s.mem.used)} / ${fmtBytes(s.mem.total)}`} />
          <p className="text-xs text-hud-muted">{t('overview.cache', { cache: fmtBytes(s.mem.cached), buffers: fmtBytes(s.mem.buffers) })}</p></div>
        <div className="flex flex-col gap-1"><Meter label={t('meters.swap')} value={s.mem.swap.total ? s.mem.swap.usedPct : null} display={s.mem.swap.total ? `${fmtBytes(s.mem.swap.used)} / ${fmtBytes(s.mem.swap.total)}` : t('overview.noSwap')} warn={50} /></div>
      </div>
      <div className="grid gap-3 md:grid-cols-3">{spark('cpu', t('overview.histCpu'), 100)}{spark('mem', t('overview.histMem'), 100)}{spark('load1', t('overview.histLoad'))}</div>
      <section><h3 className="mb-1 text-sm text-hud-primary">{t('overview.disks')}</h3>
        <table className="w-full text-sm" data-testid="lhm-disks"><thead><tr><th className={th}>{t('overview.mount')}</th><th className={th}>{t('overview.fs')}</th><th className={th}>{t('overview.size')}</th><th className={th}>{t('overview.used')}</th><th className={th}>{t('overview.free')}</th><th className={th}>%</th></tr></thead>
          <tbody>{s.disks.map((d) => (
            <tr key={`${d.device}${d.mount}`} className="border-t border-hud-border/40"><td className={td}>{d.mount}</td><td className={td}>{d.type ?? '—'}</td><td className={td}>{fmtBytes(d.size)}</td><td className={td}>{fmtBytes(d.used)}</td><td className={td}>{fmtBytes(d.avail)}</td>
              <td className={`${td} ${d.pct >= 85 ? 'text-hud-warn' : ''}`}>{fmtPct(d.pct)}</td></tr>))}</tbody></table>
        {(s.io.length > 0 || s.temps.length > 0) && <p className="mt-1 text-xs text-hud-muted">
          {s.io.map((i) => `${i.dev}: ${t('overview.io', { read: fmtRate(i.readBps), write: fmtRate(i.writeBps) })}`).join(' · ')}{s.io.length && s.temps.length ? ' · ' : ''}
          {s.temps.map((x) => `${x.label}: ${x.c} °C`).join(' · ')}</p>}
      </section>
      <section><h3 className="mb-1 text-sm text-hud-primary">{t('overview.network')}</h3>
        <table className="w-full text-sm" data-testid="lhm-net"><thead><tr><th className={th}>{t('overview.iface')}</th><th className={th}>{t('overview.addresses')}</th><th className={th}>Rx</th><th className={th}>Tx</th></tr></thead>
          <tbody>{s.net.map((n) => (
            <tr key={n.name} className="border-t border-hud-border/40"><td className={td}>{n.name}</td><td className="px-2 py-1 text-xs">{n.addrs.join(', ') || '—'}</td><td className={td}>{fmtBytes(n.rxBytes)} <span className="text-hud-muted">({fmtRate(n.rxBps)})</span></td><td className={td}>{fmtBytes(n.txBytes)} <span className="text-hud-muted">({fmtRate(n.txBps)})</span></td></tr>))}</tbody></table>
      </section>
    </div>
  );
}
