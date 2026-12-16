import { useTranslation } from 'react-i18next';
import { Sparkline } from '@ologicos/sdk';
import type { Proc, Sample } from '../useWindows';

export default function Performance({ samples, processes }: { samples: Sample[]; processes: Proc[] }) {
  const { t } = useTranslation('mod:windows');
  const th = 'px-2 py-1 text-left text-xs font-normal text-hud-muted';
  const td = 'px-2 py-1 tabular-nums';
  const spark = (key: 'cpu' | 'memory', label: string) => (
    <div className="rounded border border-hud-border/60 p-2"><div className="mb-1 text-xs text-hud-muted">{label}</div><Sparkline className="text-hud-primary" label={label} values={samples.map((x) => x[key])} min={0} max={100} /></div>);
  return (
    <div className="flex flex-col gap-4" data-testid="win-performance">
      <div className="grid gap-3 md:grid-cols-2">{spark('cpu', t('performance.cpu'))}{spark('memory', t('performance.memory'))}</div>
      <section><h3 className="mb-1 text-sm text-hud-primary">{t('performance.processes')}</h3>
        <table className="w-full text-sm" data-testid="win-processes"><thead><tr><th className={th}>{t('performance.name')}</th><th className={th}>PID</th><th className={th}>{t('meters.cpu')}</th><th className={th}>{t('meters.ram')}</th></tr></thead>
          <tbody>{processes.map((p) => (
            <tr key={`${p.pid}:${p.name}`} className="border-t border-hud-border/40"><td className={td}>{p.name}</td><td className={td}>{p.pid ?? '—'}</td><td className={td}>{t('performance.pct', { value: p.cpuPct })}</td><td className={td}>{t('performance.mb', { value: p.memoryMb })}</td></tr>))}</tbody></table>
      </section>
    </div>
  );
}
