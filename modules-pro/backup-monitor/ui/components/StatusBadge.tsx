import { useTranslation } from 'react-i18next';
import { stateText, type Asset } from '../useBackup';

export default function StatusBadge({ asset, maxH }: { asset: Pick<Asset, 'state' | 'reason'>; maxH: number }) {
  const { t } = useTranslation('mod:backup-monitor');
  const label = asset.state === 'stale' ? t('state.stale', { hours: maxH }) : t(`state.${asset.state}`);
  return <span className={`whitespace-nowrap ${stateText[asset.state]}`} title={asset.reason ? t(`reason.${asset.reason}`) : undefined} data-testid="backup-badge">● {label}</span>;
}
