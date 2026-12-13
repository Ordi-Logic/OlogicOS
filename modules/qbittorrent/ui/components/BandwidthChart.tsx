import { useTranslation } from 'react-i18next';
import { Sparkline } from '@ologicos/sdk';
import { fmtSpeed, type Sample } from '../useQbit';

/** DL / UL superposés sur la même échelle (couleurs par jetons : `currentColor`). */
export default function BandwidthChart({ samples }: { samples: Sample[] }) {
  const { t, i18n } = useTranslation('mod:qbittorrent');
  const max = Math.max(1, ...samples.map((s) => Math.max(s.dl, s.ul)));
  return (
    <div className="flex items-center gap-3" data-testid="qbit-chart">
      <div className="relative h-14 min-w-0 flex-1">
        <Sparkline className="absolute inset-0 text-hud-accent" values={samples.map((s) => s.dl)} min={0} max={max} height={56} label={t('chart.download')} />
        <Sparkline className="absolute inset-0 text-hud-warn" values={samples.map((s) => s.ul)} min={0} max={max} height={56} label={t('chart.upload')} />
      </div>
      <dl className="shrink-0 text-xs tabular-nums">
        <dt className="inline text-hud-accent">{t('chart.download')}</dt>{' '}<dd className="inline">{fmtSpeed(samples.at(-1)?.dl, i18n.language)}</dd><br />
        <dt className="inline text-hud-warn">{t('chart.upload')}</dt>{' '}<dd className="inline">{fmtSpeed(samples.at(-1)?.ul, i18n.language)}</dd><br />
        <span className="text-hud-muted">{t('chart.peak', { value: fmtSpeed(max > 1 ? max : 0, i18n.language) })}</span>
      </dl>
    </div>
  );
}
