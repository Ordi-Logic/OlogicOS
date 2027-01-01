import { useTranslation } from 'react-i18next';
import { toneText, updateTone, type Updates } from '../useHost';

export function UpdateBadge({ updates, reboot }: { updates: Updates | null; reboot: boolean }) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const tone = updateTone(updates);
  const label = !updates || updates.manager === null ? t('widget.updatesUnknown')
    : updates.total === 0 ? t('widget.upToDate')
    : (updates.security ?? 0) > 0 ? t('widget.updatesSecurity', { count: updates.total, security: updates.security })
    : t('widget.updates', { count: updates.total });
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span data-testid="lhm-updates-badge" data-tone={tone} className={`rounded border border-current px-1.5 py-0.5 text-xs ${toneText[tone]}`}>{label}</span>
      {reboot && <span data-testid="lhm-reboot-badge" role="status" className="rounded border border-current px-1.5 py-0.5 text-xs text-hud-warn">{t('widget.reboot')}</span>}
    </span>
  );
}
