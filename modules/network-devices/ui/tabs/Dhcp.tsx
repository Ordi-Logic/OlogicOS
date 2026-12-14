import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, fmtRemaining, post, useAction, useDhcp, useEndpoints, type DhcpBinding, type DhcpPool } from '../useNetworkDevices';

const th = 'px-2 py-1 text-left text-xs font-normal text-hud-muted';
const td = 'px-2 py-1 tabular-nums';
const norm = (s: string) => s.toLowerCase().replace(/[^0-9a-z.]/g, '');
const barTone = (p: number | null) => (p !== null && p >= 90 ? 'bg-hud-danger' : p !== null && p >= 75 ? 'bg-hud-warn' : 'bg-hud-ok');

function PoolCard({ p }: { p: DhcpPool }) {
  const { t } = useTranslation('mod:network-devices');
  return (
    <div className="flex flex-col gap-1 rounded border border-hud-border bg-hud-surface p-3 text-sm" data-testid="nd-dhcp-pool">
      <div className="flex items-baseline justify-between gap-2"><b className="truncate text-hud-primary">{p.name}</b><span className="tabular-nums text-hud-muted">{p.cidr ?? '—'}{p.vlan !== null ? ` · VLAN ${p.vlan}` : ''}</span></div>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.usagePct ?? 0} aria-label={t('dhcp.usage')} className="h-2 w-full overflow-hidden rounded bg-hud-border/50"><div className={`h-full ${barTone(p.usagePct)}`} style={{ width: `${p.usagePct ?? 0}%` }} /></div>
      <p className="tabular-nums text-xs">{t('dhcp.poolUsage', { used: p.allocated, total: p.total ?? '?', pct: p.usagePct ?? '—' })}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-xs text-hud-muted">
        <dt>{t('dhcp.gateway')}</dt><dd className="tabular-nums text-hud-text">{p.defaultRouter ?? '—'}</dd>
        <dt>DNS</dt><dd className="tabular-nums text-hud-text">{p.dns.join(', ') || '—'}</dd>
        <dt>{t('dhcp.range')}</dt><dd className="tabular-nums text-hud-text">{p.rangeLow ? `${p.rangeLow} – ${p.rangeHigh}` : p.cidr ?? '—'}</dd>
      </dl>
    </div>
  );
}

/** Serveur DHCP : pools (saturation), baux actifs et réservations. Écriture réservée admin/opérateur et aux pilotes qui la supportent. */
export default function Dhcp({ instanceId, canAct, canReserve }: { instanceId: string; canAct: boolean; canReserve: boolean }) {
  const { t } = useTranslation('mod:network-devices');
  const { data, error, reload } = useDhcp(instanceId);
  const endpoints = useEndpoints(instanceId);
  const info = useMemo(() => new Map(endpoints.map((e) => [e.mac, e])), [endpoints]);
  const [q, setQ] = useState('');
  const [confirm, setConfirm] = useState<{ kind: 'release' | 'reserve' | 'conflicts'; b?: DhcpBinding } | null>(null);
  const [save, setSave] = useState(true);
  const act = useAction();
  const rows = useMemo(() => {
    const n = norm(q);
    return (data?.bindings ?? []).filter((b) => {
      if (!n) return true;
      const e = b.mac ? info.get(b.mac) : undefined;
      return [b.ip, b.mac, b.hostname, e?.port, e?.vendor, b.pool].some((v) => v && norm(String(v)).includes(n));
    });
  }, [data, q, info]);

  const run = () => {
    if (!confirm) return;
    const { kind, b } = confirm;
    const call = kind === 'release' ? () => post(`${base(instanceId)}/dhcp/clear-binding`, { ip: b?.ip })
      : kind === 'reserve' ? () => post(`${base(instanceId)}/dhcp/reserve`, { ip: b?.ip, mac: b?.mac, ...(b?.hostname ? { hostname: b.hostname } : {}), save })
        : () => post(`${base(instanceId)}/dhcp/clear-conflicts`);
    void act.run(call).then((r) => { if (r) { setConfirm(null); void reload(true); } });
  };

  return (
    <div className="flex flex-col gap-4" data-testid="nd-dhcp">
      {error && <p role="alert" className="text-sm text-hud-warn">{errText(t, error)}</p>}
      <HudPanel title={t('dhcp.pools', { count: data?.pools.length ?? 0 })} actions={<Button onClick={() => void reload(true)}>{t('refresh')}</Button>}>
        {!data?.pools.length ? <p className="text-sm text-hud-muted">{data ? t('none') : t('loading')}</p>
          : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{data.pools.map((p) => <PoolCard key={p.name} p={p} />)}</div>}
      </HudPanel>
      {data && data.conflicts.length > 0 && (
        <HudPanel title={t('dhcp.conflicts', { count: data.conflicts.length })} actions={canAct ? <Button data-testid="nd-dhcp-clear-conflicts" onClick={() => setConfirm({ kind: 'conflicts' })}>{t('dhcp.clearConflicts')}</Button> : undefined}>
          <p className="text-sm text-hud-warn" data-testid="nd-dhcp-conflicts">{data.conflicts.map((c) => c.ip).join(', ')}</p>
        </HudPanel>)}
      <HudPanel title={t('dhcp.leases', { count: rows.length })}>
        <input className={`${inputClass} mb-3`} data-testid="nd-dhcp-search" aria-label={t('dhcp.search')} placeholder={t('dhcp.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        {rows.length === 0 ? <p className="text-sm text-hud-muted">{t('dhcp.none')}</p> : (
          <table className="w-full text-sm">
            <thead><tr><th className={th}>IP</th><th className={th}>MAC</th><th className={th}>{t('mac.hostname')}</th><th className={th}>{t('mac.vendor')}</th><th className={th}>{t('mac.port')}</th><th className={th}>{t('dhcp.kind')}</th><th className={th}>{t('dhcp.remaining')}</th>{canAct && <th className={th}><span className="sr-only">{t('dhcp.actions')}</span></th>}</tr></thead>
            <tbody>
              {rows.slice(0, 500).map((b) => {
                const e = b.mac ? info.get(b.mac) : undefined;
                return (
                  <tr key={`${b.ip}-${b.mac}`} className="border-t border-hud-border/40" data-testid="nd-dhcp-row">
                    <td className={td}>{b.ip}</td><td className={td}>{b.mac ?? '—'}</td><td className={td}>{b.hostname ?? e?.hostname ?? '—'}</td><td className={td}>{e?.vendor ?? '—'}</td><td className={td}>{e?.port ?? '—'}</td>
                    <td className={td}><span className={`rounded border px-1.5 py-0.5 text-xs ${b.type === 'manual' ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted'}`}>{t(`dhcp.type.${b.type}`)}</span></td>
                    <td className={td}>{fmtRemaining(b, t)}</td>
                    {canAct && (
                      <td className={`${td} whitespace-nowrap text-right`}>
                        {b.type === 'automatic' && b.mac && canReserve && <Button data-testid="nd-dhcp-reserve" onClick={() => setConfirm({ kind: 'reserve', b })}>{t('dhcp.reserve')}</Button>}{' '}
                        {b.type === 'automatic' && <Button data-testid="nd-dhcp-release" onClick={() => setConfirm({ kind: 'release', b })}>{t('dhcp.release')}</Button>}
                      </td>)}
                  </tr>);
              })}
            </tbody>
          </table>)}
      </HudPanel>
      {confirm && (
        <ConfirmDialog title={t(`dhcp.confirm.${confirm.kind}.title`)} warning={t(`dhcp.confirm.${confirm.kind}.warn`, { ip: confirm.b?.ip ?? '', mac: confirm.b?.mac ?? '' })}
          confirmLabel={t('actions.confirm')} busy={act.busy} error={errText(t, act.error)} onCancel={() => { setConfirm(null); }} onConfirm={run}>
          {confirm.kind === 'reserve' && (
            <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} data-testid="nd-dhcp-save" />{t('dhcp.saveConfig')}</label>)}
        </ConfirmDialog>)}
    </div>
  );
}
