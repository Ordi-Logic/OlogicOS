import { useTranslation } from 'react-i18next';
import { HudPanel } from '@ologicos/sdk';
import { base, useResource, type Tunnel } from '../useCloudflare';

const tone: Record<Tunnel['status'], string> = { healthy: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', inactive: 'text-hud-muted', unknown: 'text-hud-muted' };

export default function Tunnels({ instanceId, hasAccount }: { instanceId: string; hasAccount: boolean }) {
  const { t } = useTranslation('mod:cloudflare');
  const { data } = useResource<{ tunnels: Tunnel[] }>(hasAccount ? `${base(instanceId)}/tunnels` : null);
  if (!hasAccount) return <p className="text-sm text-hud-muted">{t('needAccount')}</p>;
  return (
    <HudPanel title={t('tunnels.title')}>
      {data === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : data === undefined ? <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p> : data.tunnels.length === 0 ? <p className="text-sm text-hud-muted">{t('tunnels.empty')}</p> : (
        <ul className="flex flex-col gap-2 text-sm" data-testid="cf-tunnels">
          {data.tunnels.map((x) => (
            <li key={x.id} className="border-t border-hud-border/50 pt-2 first:border-0 first:pt-0" data-testid="cf-tunnel-row">
              <span className="flex items-center justify-between gap-2"><span>{x.name}</span><span className={tone[x.status]}>{t(`tunnels.status.${x.status}`)}</span></span>
              <span className="text-xs text-hud-muted">{t('tunnels.connections', { count: x.connections.length })}{x.connections[0]?.version ? ` · cloudflared ${x.connections[0].version}` : ''}{x.connections.length ? ` · ${[...new Set(x.connections.map((c) => c.colo))].join(', ')}` : ''}</span>
            </li>))}
        </ul>)}
    </HudPanel>
  );
}
