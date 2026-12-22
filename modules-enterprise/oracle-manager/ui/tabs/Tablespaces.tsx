import { useTranslation } from 'react-i18next';
import { HudPanel, Meter } from '@ologicos/sdk';
import { fmtMb, pctClass, type Snapshot } from '../useOracle';

export default function Tablespaces({ snapshot }: { snapshot: Snapshot }) {
  const { t } = useTranslation('mod:oracle-manager');
  const unavailable = snapshot.unavailable.find((u) => u.section === 'tablespaces');
  return (
    <HudPanel title={t('tablespaces.title')}>
      {unavailable ? <p className="text-sm text-hud-warn">{t('tablespaces.unavailable', { code: unavailable.code })}</p> : snapshot.tablespaces.length === 0 ? <p className="text-sm text-hud-muted">{t('tablespaces.empty')}</p> : (
        <table className="w-full text-sm" data-testid="ora-tablespaces">
          <thead><tr className="text-left text-hud-muted"><th className="px-2 py-1">{t('tablespaces.name')}</th><th className="px-2 py-1">{t('tablespaces.kind')}</th><th className="px-2 py-1">{t('tablespaces.used')}</th><th className="px-2 py-1">{t('tablespaces.size')}</th><th className="w-48 px-2 py-1">{t('tablespaces.pct')}</th></tr></thead>
          <tbody>
            {snapshot.tablespaces.map((ts) => (
              <tr key={ts.name} className="border-t border-hud-border/50">
                <td className="px-2 py-1 font-medium">{ts.name}</td><td className="px-2 py-1 text-hud-muted">{ts.kind}</td>
                <td className="px-2 py-1 tabular-nums">{fmtMb(ts.usedMb, t)}</td><td className="px-2 py-1 tabular-nums">{fmtMb(ts.sizeMb, t)}</td>
                <td className="px-2 py-1"><span className={`mr-2 tabular-nums ${pctClass(ts.usedPct)}`}>{ts.usedPct ?? '—'} %</span><Meter value={ts.usedPct} warn={90} label={ts.name} /></td>
              </tr>))}
          </tbody>
        </table>)}
    </HudPanel>
  );
}
