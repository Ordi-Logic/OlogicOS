import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, inputClass } from '@ologicos/sdk';
import { base, useEndpoints, useNeighbors, type MacEntry, type Vlan } from '../useNetworkDevices';

const th = 'px-2 py-1 text-left text-xs font-normal text-hud-muted';
const td = 'px-2 py-1 tabular-nums';
const norm = (s: string) => s.toLowerCase().replace(/[^0-9a-z/]/g, '');

/** VLANs et table MAC (jeu CLI « lent », mis en cache serveur) avec recherche d'appareil. */
export default function VlanMac({ instanceId, hosts = false, neighbors = false }: { instanceId: string; hosts?: boolean; neighbors?: boolean }) {
  const { t } = useTranslation('mod:network-devices');
  const [vlans, setVlans] = useState<Vlan[]>([]);
  const [macs, setMacs] = useState<MacEntry[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const endpoints = useEndpoints(instanceId, hosts);
  const nb = useNeighbors(instanceId, neighbors);
  const uplinkBy = useMemo(() => new Map(nb.uplinkPorts.map((u) => [norm(u.port), u])), [nb.uplinkPorts]);
  const byMac = useMemo(() => new Map(endpoints.map((e) => [e.mac, e])), [endpoints]);
  const load = useCallback(async (refresh = false) => {
    setLoading(true); setErr(null);
    try {
      const qs = refresh ? '?refresh=true' : '';
      const [v, m] = await Promise.all([apiFetch<{ vlans: Vlan[]; error: string | null }>(`${base(instanceId)}/vlans${qs}`), apiFetch<{ entries: MacEntry[]; error: string | null }>(`${base(instanceId)}/mac`)]);
      setVlans(v.vlans); setMacs(m.entries); setErr(v.error ?? m.error);
    } catch (e) { setErr(e instanceof Error ? e.message : 'error'); } finally { setLoading(false); }
  }, [instanceId]);
  useEffect(() => { void load(); }, [load]);
  const filtered = useMemo(() => {
    const n = norm(q);
    if (!n) return macs;
    return macs.filter((m) => { const e = byMac.get(m.mac); return norm(m.mac).includes(n) || norm(m.port).includes(n) || String(m.vlan ?? '') === q.trim() || norm(e?.ip ?? '').includes(n) || norm(e?.hostname ?? '').includes(n) || norm(e?.vendor ?? '').includes(n); });
  }, [macs, q, byMac]);
  return (
    <div className="flex flex-col gap-4" data-testid="nd-vlanmac">
      {err && <p role="alert" className="text-sm text-hud-warn">{t(`errors.${err}`, { defaultValue: err })}</p>}
      <HudPanel title={t('vlan.title', { count: vlans.length })} actions={<Button disabled={loading} onClick={() => void load(true)}>{t('refresh')}</Button>}>
        {vlans.length === 0 ? <p className="text-sm text-hud-muted">{loading ? t('loading') : t('none')}</p> : (
          <table className="w-full text-sm"><thead><tr><th className={th}>ID</th><th className={th}>{t('vlan.name')}</th><th className={th}>{t('vlan.ports')}</th></tr></thead>
            <tbody>{vlans.map((v) => <tr key={v.id} className="border-t border-hud-border/40" data-testid="nd-vlan-row"><td className={td}>{v.id}</td><td className={td}>{v.name}</td><td className={`${td} break-words`}>{v.ports.join(', ') || '—'}</td></tr>)}</tbody></table>)}
      </HudPanel>
      <HudPanel title={t('mac.title', { count: filtered.length })}>
        <input className={`${inputClass} mb-3`} data-testid="nd-mac-search" aria-label={t('mac.search')} placeholder={t('mac.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        {filtered.length === 0 ? <p className="text-sm text-hud-muted">{loading ? t('loading') : t('mac.none')}</p> : (
          <table className="w-full text-sm"><thead><tr><th className={th}>MAC</th><th className={th}>VLAN</th><th className={th}>{t('mac.port')}</th><th className={th}>{t('mac.type')}</th>{hosts && <><th className={th}>IP</th><th className={th}>{t('mac.hostname')}</th><th className={th}>{t('mac.vendor')}</th></>}</tr></thead>
            <tbody>{filtered.slice(0, 500).map((m) => <tr key={`${m.mac}-${m.vlan}`} className="border-t border-hud-border/40" data-testid="nd-mac-row"><td className={td}>{m.mac}</td><td className={td}>{m.vlan ?? '—'}</td><td className={td}>{m.port}{(() => { const u = uplinkBy.get(norm(m.port)); return u ? <span className="ml-2 rounded border border-hud-accent px-1 text-[10px] text-hud-primary" data-testid="nd-uplink-badge">{u.remotePort ? t('neighbors.uplinkBadge', { name: u.neighbor ?? '?', port: u.remotePort }) : t('neighbors.uplinkBadgeNoPort', { name: u.neighbor ?? '?' })}</span> : null; })()}</td><td className={td}>{m.type}</td>{hosts && <><td className={td}>{byMac.get(m.mac)?.ip ?? '—'}</td><td className={td}>{byMac.get(m.mac)?.hostname ?? '—'}</td><td className={td}>{byMac.get(m.mac)?.vendor ?? '—'}</td></>}</tr>)}</tbody></table>)}
      </HudPanel>
    </div>
  );
}
