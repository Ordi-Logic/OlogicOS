import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, inputClass } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import SignalBars from '../components/SignalBars';
import { base, errText, fmtUptime, post, useAction, type Snapshot, type WifiClient } from '../useCme';

const SELECT = `${inputClass} w-auto`;

function Detail({ instanceId, client, canAct, onClose, onChanged }: { instanceId: string; client: WifiClient; canAct: boolean; onClose: () => void; onChanged: () => void }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const [raw, setRaw] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState(false);
  const load = useAction(); const deauth = useAction();
  const row = (k: string, v: string | number | null | undefined) => <><dt className="text-hud-muted">{k}</dt><dd className="break-all tabular-nums">{v === null || v === undefined || v === '' ? '—' : v}</dd></>;
  return (
    <HudPanel title={`${t('clients.detail')} — ${client.hostname ?? client.mac}`}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" data-testid="cme-client-detail">
        {row(t('clients.cols.mac'), client.mac)}{row(t('clients.cols.ip'), client.ip)}{row(t('clients.cols.host'), client.hostname)}
        {row(t('clients.cols.ap'), client.ap)}{row(t('clients.cols.ssid'), client.ssid)}{row(t('clients.cols.band'), client.band ? t(`band.${client.band}`) : null)}
        {row(t('clients.cols.protocol'), client.protocol)}{row(t('clients.cols.channel'), client.channel)}{row(t('clients.rssi'), client.rssi === null ? null : `${client.rssi} dBm`)}{row(t('clients.snr'), client.snr === null ? null : `${client.snr} dB`)}
        {row(t('clients.cols.state'), client.state ? t(`clients.state.${client.state}`, { defaultValue: client.state }) : null)}{row(t('clients.cols.duration'), fmtUptime(client.durationSec, t))}
      </dl>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {canAct && <Button data-testid="cme-client-raw" disabled={load.busy} onClick={() => void load.run(() => apiFetch<{ raw: string }>(`${base(instanceId)}/clients/${encodeURIComponent(client.mac)}`)).then((r) => { if (r) setRaw(r.raw); })}>{load.busy ? t('loading') : t('clients.rawTitle')}</Button>}
        {canAct && <Button data-testid="cme-deauth" onClick={() => { setDone(false); setConfirm(true); }}>{t('clients.deauth')}</Button>}
        <Button onClick={onClose}>{t('clients.close')}</Button>
        {done && <span role="status" className="text-sm text-hud-ok">{t('clients.deauthDone', { mac: client.mac })}</span>}
        {load.error && <span role="alert" className="text-sm text-hud-danger">{errText(t, load.error)}</span>}
      </div>
      {raw !== null && <pre className="mt-3 max-h-64 overflow-auto whitespace-pre text-xs text-hud-text" tabIndex={0} data-testid="cme-client-raw-text">{raw}</pre>}
      {confirm && (
        <ConfirmDialog title={t('clients.deauthTitle', { mac: client.mac })} warning={t('clients.deauthWarn')} confirmLabel={t('clients.deauth')} busy={deauth.busy} error={errText(t, deauth.error)} onCancel={() => setConfirm(false)}
          onConfirm={() => void deauth.run(() => post(`${base(instanceId)}/clients/${encodeURIComponent(client.mac)}/deauth`)).then((r) => { if (r) { setConfirm(false); setDone(true); onChanged(); } })} />)}
    </HudPanel>
  );
}

/** Tableau des clients Wi-Fi : recherche, filtres AP / SSID / bande, qualité du signal, panneau de détail. */
export default function Clients({ instanceId, snapshot, canAct, onChanged }: { instanceId: string; snapshot: Snapshot; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const [q, setQ] = useState(''); const [ap, setAp] = useState(''); const [ssid, setSsid] = useState(''); const [band, setBand] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const aps = useMemo(() => [...new Set(snapshot.clients.map((c) => c.ap).filter((x): x is string => !!x))].sort(), [snapshot.clients]);
  const ssids = useMemo(() => [...new Set(snapshot.clients.map((c) => c.ssid).filter((x): x is string => !!x))].sort(), [snapshot.clients]);
  const needle = q.trim().toLowerCase();
  const rows = snapshot.clients.filter((c) => (!ap || c.ap === ap) && (!ssid || c.ssid === ssid) && (!band || c.band === band)
    && (!needle || [c.mac, c.ip, c.hostname, c.username].some((v) => v?.toLowerCase().includes(needle))));
  const selected = snapshot.clients.find((c) => c.mac === sel) ?? null;
  return (
    <div className="flex flex-col gap-3" data-testid="cme-clients">
      <div className="flex flex-wrap items-end gap-2">
        <input className={`${inputClass} min-w-56 flex-1`} type="search" aria-label={t('clients.search')} placeholder={t('clients.search')} data-testid="cme-search" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className={SELECT} aria-label={t('clients.filterAp')} data-testid="cme-filter-ap" value={ap} onChange={(e) => setAp(e.target.value)}><option value="">{t('clients.filterAp')} : {t('clients.all')}</option>{aps.map((a) => <option key={a} value={a}>{a}</option>)}</select>
        <select className={SELECT} aria-label={t('clients.filterSsid')} data-testid="cme-filter-ssid" value={ssid} onChange={(e) => setSsid(e.target.value)}><option value="">{t('clients.filterSsid')} : {t('clients.all')}</option>{ssids.map((s) => <option key={s} value={s}>{s}</option>)}</select>
        <select className={SELECT} aria-label={t('clients.filterBand')} data-testid="cme-filter-band" value={band} onChange={(e) => setBand(e.target.value)}><option value="">{t('band.all')}</option><option value="2.4">{t('band.2.4')}</option><option value="5">{t('band.5')}</option></select>
        <span className="text-xs text-hud-muted" data-testid="cme-count">{t('clients.count', { shown: rows.length, total: snapshot.clients.length })}</span>
      </div>
      {selected && <Detail key={selected.mac} instanceId={instanceId} client={selected} canAct={canAct} onClose={() => setSel(null)} onChanged={onChanged} />}
      <div className="overflow-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-hud-muted"><tr>{(['host', 'mac', 'ip', 'ap', 'ssid', 'band', 'protocol', 'signal', 'state', 'duration'] as const).map((k) => <th key={k} scope="col" className="px-2 py-1 font-normal">{t(`clients.cols.${k}`)}</th>)}</tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.mac} tabIndex={0} aria-selected={sel === c.mac} data-testid="cme-client-row" data-mac={c.mac} onClick={() => setSel(c.mac)} onKeyDown={(e) => { if (e.key === 'Enter') setSel(c.mac); }}
                className={`cursor-pointer border-t border-hud-border/50 hover:bg-hud-accent/10 ${sel === c.mac ? 'bg-hud-accent/10' : ''}`}>
                <td className="px-2 py-1.5">{c.hostname ?? '—'}</td><td className="px-2 py-1.5 tabular-nums">{c.mac}</td><td className="px-2 py-1.5 tabular-nums">{c.ip ?? '—'}</td>
                <td className="px-2 py-1.5">{c.ap ?? '—'}</td><td className="px-2 py-1.5">{c.ssid ?? '—'}</td><td className="px-2 py-1.5">{c.band ? t(`band.${c.band}`) : '—'}</td>
                <td className="px-2 py-1.5">{c.protocol ?? '—'}</td><td className="px-2 py-1.5"><SignalBars rssi={c.rssi} snr={c.snr} /></td>
                <td className={`px-2 py-1.5 ${c.state === 'RUN' ? 'text-hud-ok' : 'text-hud-warn'}`}>{c.state ? t(`clients.state.${c.state}`, { defaultValue: c.state }) : '—'}</td><td className="px-2 py-1.5">{fmtUptime(c.durationSec, t)}</td>
              </tr>))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="p-3 text-sm text-hud-muted" data-testid="cme-clients-empty">{t('clients.none')}</p>}
      </div>
    </div>
  );
}
