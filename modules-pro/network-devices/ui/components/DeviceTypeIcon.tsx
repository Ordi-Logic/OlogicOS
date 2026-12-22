import { useTranslation } from 'react-i18next';
import { Icon } from '@ologicos/sdk';
import type { NeighborType } from '../useNetworkDevices';

const ICON: Record<NeighborType, string> = { router: 'shield', switch: 'layers', ap: 'globe', phone: 'activity', server: 'server', unknown: 'box' };

/** Icône + libellé traduit du type d'équipement voisin (routeur, switch, borne Wi-Fi, téléphone, serveur). */
export default function DeviceTypeIcon({ type }: { type: NeighborType }) {
  const { t } = useTranslation('mod:network-devices');
  return <span className="inline-flex items-center gap-1" data-testid="nd-nb-type" data-type={type}><span className="text-hud-primary"><Icon name={ICON[type] ?? 'box'} size={14} /></span>{t(`neighbors.type.${type}`)}</span>;
}
