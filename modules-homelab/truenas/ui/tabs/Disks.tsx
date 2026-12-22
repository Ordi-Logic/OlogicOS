import { useTranslation } from 'react-i18next';
import { Meter } from '@ologicos/sdk';
import { fmtBytes, tempTone, type Disk } from '../useTruenas';

const ICON: Record<Disk['type'], string> = { HDD: '◉', SSD: '▣', NVMe: '▰' };

export default function Disks({ disks }: { disks: Disk[] }) {
  const { t, i18n } = useTranslation('mod:truenas');
  if (!disks.length) return <p className="text-sm text-hud-muted">{t('none')}</p>;
  return (
    <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {disks.map((d) => (
        <li key={d.name} className="rounded-md border border-hud-border bg-hud-surface p-3" data-testid="truenas-disk">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-hud-primary"><span aria-hidden="true">{ICON[d.type]}</span> {d.name} <span className="text-xs text-hud-muted">· {t(`disks.type.${d.type}`)}</span></span>
            <span className={`text-xs ${d.smart === 'FAILED' ? 'text-hud-danger' : d.smart === 'PASSED' ? 'text-hud-ok' : 'text-hud-muted'}`}>
              {t('disks.smart')} : {t(d.smart === 'PASSED' ? 'disks.smartPASSED' : d.smart === 'FAILED' ? 'disks.smartFAILED' : 'disks.smartUnknown')}
            </span>
          </div>
          <p className="truncate text-xs">{d.model ?? '—'} · {fmtBytes(d.size, i18n.language)}</p>
          <p className="truncate text-xs text-hud-muted">{t('disks.serial')} : {d.serial ?? '—'}</p>
          <p className="mb-1 text-xs text-hud-muted">{t('disks.pool')} : {d.pool ?? t('disks.noPool')}</p>
          <div className={tempTone(d.tempC)}><Meter value={d.tempC} warn={50} label={t('disks.temp')} display={d.tempC === null ? '—' : `${d.tempC} °C`} /></div>
        </li>
      ))}
    </ul>
  );
}
