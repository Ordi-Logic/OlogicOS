import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HudPanel, inputClass } from '@ologicos/sdk';
import DeviceTypeIcon from '../components/DeviceTypeIcon';
import { useNeighbors } from '../useNetworkDevices';

const th = 'px-2 py-1 text-left text-xs font-normal text-hud-muted';
const td = 'px-2 py-1';
const norm = (s: unknown) => String(s ?? '').toLowerCase();

/** Voisins LLDP / CDP : liens physiques découverts (port local ↔ équipement distant + port distant), PoE et VLAN natif. */
export default function Neighbors({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:network-devices');
  const { neighbors, error } = useNeighbors(instanceId);
  const [q, setQ] = useState('');
  const rows = useMemo(() => {
    const n = norm(q).trim();
    return n ? neighbors.filter((x) => [x.localPort, x.remoteDeviceName, x.remotePort, x.remoteIp, x.platform, x.remoteChassisId, x.deviceType].some((v) => norm(v).includes(n))) : neighbors;
  }, [neighbors, q]);
  return (
    <HudPanel title={t('neighbors.title', { count: rows.length })}>
      <div data-testid="nd-neighbors">
        {error && <p role="alert" className="mb-2 text-sm text-hud-warn">{t('loadError')}</p>}
        <input className={`${inputClass} mb-3`} data-testid="nd-nb-search" aria-label={t('neighbors.search')} placeholder={t('neighbors.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        {rows.length === 0 ? <p className="text-sm text-hud-muted">{t('neighbors.none')}</p> : (
          <div className="overflow-auto">
            <table className="w-full text-sm">
              <thead><tr>
                <th className={th}>{t('neighbors.localPort')}</th><th className={th}>{t('neighbors.remoteDevice')}</th><th className={th}>{t('neighbors.remotePort')}</th><th className={th}>{t('neighbors.mgmtIp')}</th>
                <th className={th}>{t('neighbors.platform')}</th><th className={th}>{t('neighbors.typeCol')}</th><th className={th}>{t('neighbors.protocols')}</th><th className={th}>{t('neighbors.poeVlan')}</th>
              </tr></thead>
              <tbody>{rows.map((n) => (
                <tr key={`${n.localPort}|${n.remoteDeviceName}|${n.remoteChassisId}`} className="border-t border-hud-border/40" data-testid="nd-nb-row">
                  <td className={`${td} tabular-nums`}>{n.localPort}</td>
                  <td className={td} title={n.remoteChassisId ?? undefined}>{n.remoteDeviceName ?? '—'}</td>
                  <td className={`${td} tabular-nums`}>{n.remotePort ?? '—'}</td>
                  <td className={`${td} tabular-nums`}>{n.remoteIp ?? '—'}</td>
                  <td className={td} title={n.systemDescription ?? undefined}>{n.platform ?? '—'}</td>
                  <td className={td}><DeviceTypeIcon type={n.deviceType} /></td>
                  <td className={td}><span className="flex gap-1">{n.protocols.map((p) => <span key={p} className="rounded border border-hud-accent px-1 text-[10px] text-hud-primary" data-testid="nd-nb-proto">{p}</span>)}</span></td>
                  <td className={`${td} tabular-nums text-xs`}>{[n.powerDrawnWatts != null ? t('neighbors.poeW', { watts: n.powerDrawnWatts }) : null, (n.nativeVlan ?? n.vlanId) != null ? t('neighbors.vlanN', { vlan: n.nativeVlan ?? n.vlanId }) : null].filter(Boolean).join(' · ') || '—'}</td>
                </tr>))}</tbody>
            </table>
          </div>)}
      </div>
    </HudPanel>
  );
}
