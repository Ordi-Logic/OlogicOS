import { useTranslation } from 'react-i18next';
import { qualityLevel, qualityOf, qualityText } from '../useCme';

const BAR = { excellent: 'bg-hud-ok', good: 'bg-hud-ok', fair: 'bg-hud-warn', poor: 'bg-hud-danger', unknown: 'bg-hud-border' } as const;

/** Indicateur de qualité du signal (4 barres + valeurs RSSI/SNR) : le niveau est aussi donné en texte. */
export default function SignalBars({ rssi, snr }: { rssi: number | null; snr: number | null }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const q = qualityOf(rssi, snr);
  const level = qualityLevel(q);
  const label = t(`clients.quality.${q}`);
  return (
    <span className="inline-flex items-center gap-2" data-testid="cme-signal" data-quality={q} title={label}>
      <span className="inline-flex h-4 items-end gap-0.5" aria-hidden="true">
        {[1, 2, 3, 4].map((n) => <span key={n} className={`w-1 rounded-sm ${n <= level ? BAR[q] : 'bg-hud-border/60'}`} style={{ height: `${n * 25}%` }} />)}
      </span>
      <span className={`text-xs tabular-nums ${qualityText[q]}`}>
        {rssi === null ? '—' : `${rssi} dBm`}{snr === null ? '' : ` · ${snr} dB`}
        <span className="sr-only"> {label}</span>
      </span>
    </span>
  );
}
