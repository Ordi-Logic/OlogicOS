import { useTranslation } from 'react-i18next';
import { HudPanel } from '@ologicos/sdk';
import { fmtInt, type Snapshot } from '../useCloudflare';

export default function Zones({ snapshot, onOpen }: { snapshot: Snapshot; onOpen: (zone: string) => void }) {
  const { t, i18n } = useTranslation('mod:cloudflare');
  return (
    <div className="flex flex-col gap-4" data-testid="cf-zones">
      {snapshot.token?.expiresOn && <p className="text-sm text-hud-muted">{t('zones.tokenExpires', { date: new Date(snapshot.token.expiresOn).toLocaleDateString(i18n.language) })}</p>}
      <HudPanel title={t('zones.title')}>
        {snapshot.zones.length === 0 ? <p className="text-sm text-hud-muted">{t('zones.empty')}</p> : (
          <table className="w-full text-left text-sm">
            <thead className="hud-label"><tr><th className="p-1">{t('zones.name')}</th><th className="p-1">{t('zones.status')}</th><th className="p-1">{t('zones.plan')}</th><th className="p-1">{t('zones.records')}</th><th className="p-1">{t('zones.nameServers')}</th></tr></thead>
            <tbody>
              {snapshot.zones.map((z) => (
                <tr key={z.id} className="border-t border-hud-border/50" data-testid="cf-zone-row">
                  <td className="p-1"><button type="button" className="text-hud-primary hover:underline" onClick={() => onOpen(z.name)}>{z.name}</button></td>
                  <td className={`p-1 ${z.status === 'active' && !z.paused ? 'text-hud-ok' : 'text-hud-warn'}`}>{z.paused ? t('zones.paused') : z.status}</td>
                  <td className="p-1">{z.plan}</td>
                  <td className="p-1 tabular-nums">{fmtInt(z.records ?? null, i18n.language)}</td>
                  <td className="max-w-64 truncate p-1 text-xs text-hud-muted" title={z.nameServers.join(', ')}>{z.nameServers.join(', ')}</td>
                </tr>))}
            </tbody>
          </table>)}
      </HudPanel>
    </div>
  );
}
