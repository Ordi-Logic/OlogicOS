import { useTranslation } from 'react-i18next';
import type { Capabilities } from '../useNetworkDevices';

const FLAGS = ['supportsSshCli', 'supportsTelnet', 'supportsSnmp', 'supportsVlanConfig', 'supportsSaveConfig', 'supportsRoutingTable', 'supportsTunnels', 'supportsNat'] as const;

/** Badges des capacités actives du modèle (PoE avec son budget). */
export default function CapabilityBadges({ caps }: { caps: Capabilities | undefined }) {
  const { t } = useTranslation('mod:network-devices');
  if (!caps) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" data-testid="nd-caps" aria-label={t('caps.title')}>
      {caps.supportsPoe && <li className="rounded border border-hud-accent px-1.5 py-0.5 text-xs text-hud-primary">{t('caps.poeBudget', { watts: caps.poeBudgetWatts })}</li>}
      {FLAGS.filter((f) => caps[f]).map((f) => <li key={f} className="rounded border border-hud-border px-1.5 py-0.5 text-xs text-hud-muted">{t(`caps.${f}`)}</li>)}
    </ul>
  );
}
