import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Meter, Sparkline } from '@ologicos/sdk';
import { base, fmtMbps, type Sample, type Snapshot } from '../usePlex';

export default function Stats({ instanceId, snapshot }: { instanceId: string; snapshot: Snapshot }) {
  const { t, i18n } = useTranslation('mod:plex');
  const [samples, setSamples] = useState<Sample[]>([]);
  useEffect(() => {
    let alive = true;
    apiFetch<{ samples: Sample[] }>(`${base(instanceId)}/history?limit=120`).then((r) => { if (alive) setSamples(r.samples); }, () => undefined);
    return () => { alive = false; };
  }, [instanceId, snapshot.ts]);
  const series = (k: keyof Sample) => samples.map((s) => (typeof s[k] === 'number' ? (s[k] as number) : null));
  const res = snapshot.resources;
  const Card = ({ label, values, now, max }: { label: string; values: (number | null)[]; now: string; max?: number }) => (
    <div className="rounded-md border border-hud-border bg-hud-surface p-3">
      <div className="mb-1 flex justify-between text-xs"><span className="hud-label">{label}</span><span className="tabular-nums text-hud-text">{now}</span></div>
      <Sparkline values={values} min={0} max={max} label={label} className="text-hud-accent" />
    </div>
  );
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v.toFixed(0)} %`);
  const bw = snapshot.bandwidth;
  const total = Math.max(bw.totalMbps, 0.0001);
  return (
    <div className="flex flex-col gap-3" data-testid="plex-stats">
      {samples.length < 2 && <p className="text-sm text-hud-muted">{t('stats.empty')}</p>}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Card label={t('stats.hostCpu')} values={series('cpu')} now={pct(res?.hostCpu)} max={100} />
        <Card label={t('stats.hostMem')} values={series('mem')} now={pct(res?.hostMem)} max={100} />
        <Card label={t('stats.procCpu')} values={series('procCpu')} now={pct(res?.procCpu)} max={100} />
        <Card label={t('stats.procMem')} values={series('procMem')} now={pct(res?.procMem)} max={100} />
        <Card label={t('stats.bandwidth')} values={series('mbps')} now={fmtMbps(bw.totalMbps, i18n.language)} />
        <Card label={t('stats.transcodes')} values={series('transcodes')} now={String(snapshot.counts.transcode)} />
      </div>
      <div className="rounded-md border border-hud-border bg-hud-surface p-3">
        <h3 className="hud-label mb-2">{t('stats.network')}</h3>
        <div className="grid gap-3 md:grid-cols-2">
          <Meter value={(bw.localMbps / total) * 100} warn={101} label={t('stats.local')} display={fmtMbps(bw.localMbps, i18n.language)} />
          <Meter value={(bw.remoteMbps / total) * 100} warn={101} label={t('stats.remote')} display={fmtMbps(bw.remoteMbps, i18n.language)} />
        </div>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <Sparkline values={series('localMbps')} min={0} label={t('stats.local')} className="text-hud-accent" />
          <Sparkline values={series('remoteMbps')} min={0} label={t('stats.remote')} className="text-hud-warn" />
        </div>
      </div>
    </div>
  );
}
