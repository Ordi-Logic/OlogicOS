import { useTranslation } from 'react-i18next';
import { Icon } from '@ologicos/sdk';
import { safeUrl, type Port, type Risk } from '../useScanner';

export const riskClass: Record<Risk, string> = {
  info: 'border-hud-border text-hud-text', low: 'border-hud-border text-hud-text',
  medium: 'border-hud-warn text-hud-warn', high: 'border-hud-danger text-hud-danger',
};

/** Pastille d'un port ouvert : numéro + application/service, couleur selon le risque, lien externe si service web confirmé. */
export default function PortBadge({ p }: { p: Port }) {
  const { t } = useTranslation('mod:network-scanner');
  const name = p.detectedApp ?? (p.serviceName === 'unknown' ? t('host.unknownService') : p.serviceName);
  const url = safeUrl(p.webUrl);
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs tabular-nums ${riskClass[p.riskLevel] ?? riskClass.info}`} data-testid="port-badge" data-risk={p.riskLevel} title={`${name} — ${t(`risk.${p.riskLevel}`)}`}>
      <span>{p.port}</span><span className="text-hud-muted">{name}</span>
      {url && (
        <a href={url} target="_blank" rel="noopener noreferrer" aria-label={t('host.openLink', { url })} className="text-hud-primary hover:text-hud-accent" onClick={(e) => e.stopPropagation()}>
          <Icon name="external" size={12} />
        </a>
      )}
    </span>
  );
}
