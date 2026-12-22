import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import { base, fmtBytes, fmtDate, fmtEta, fmtPct, fmtSpeed, type Torrent } from '../useQbit';

const TABS = ['general', 'trackers', 'peers', 'files'] as const;
type Tab = (typeof TABS)[number];
const KIND: Record<Tab, string> = { general: 'properties', trackers: 'trackers', peers: 'peers', files: 'files' };
const REFRESH_MS = 5000;
type Row = Record<string, string | number | boolean | null>;

/** Tiroir d'inspection : données à la demande, rafraîchies toutes les 5 s tant qu'il est ouvert. */
export default function Inspector({ instanceId, torrent, onClose }: { instanceId: string; torrent: Torrent; onClose: () => void }) {
  const { t, i18n } = useTranslation('mod:qbittorrent');
  const [tab, setTab] = useState<Tab>('general');
  const [data, setData] = useState<Row | Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const L = i18n.language;

  useEffect(() => {
    let alive = true;
    setData(null); setFailed(false);
    const load = () => apiFetch<{ data: Row | Row[] }>(`${base(instanceId)}/torrents/${torrent.hash}/${KIND[tab]}`)
      .then((r) => { if (alive) { setData(r.data); setFailed(false); } }).catch(() => { if (alive) setFailed(true); });
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [instanceId, torrent.hash, tab]);

  const list = Array.isArray(data) ? data : [];
  const props = !Array.isArray(data) ? data : null;
  const kv = (k: string, v: string) => <div key={k} className="flex justify-between gap-3"><dt className="text-hud-muted">{t(`inspector.${k}`)}</dt><dd className="truncate text-right tabular-nums">{v}</dd></div>;
  const cell = 'px-2 py-1 text-left';

  return (
    <section className="flex h-56 shrink-0 flex-col rounded border border-hud-border bg-hud-surface" aria-label={t('inspector.title', { name: torrent.name })} data-testid="qbit-inspector">
      <header className="flex items-center gap-2 border-b border-hud-border px-2">
        <div role="tablist" className="flex gap-1">
          {TABS.map((k) => (
            <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`}>{t(`inspector.tabs.${k}`)}</button>
          ))}
        </div>
        <span className="min-w-0 flex-1 truncate text-xs text-hud-muted" title={torrent.name}>{torrent.name}</span>
        <Button className="!px-2 !py-0.5 text-xs" onClick={onClose}>{t('close')}</Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-2 text-sm" role="tabpanel">
        {failed && <p role="alert" className="text-hud-danger">{t('inspector.loadError')}</p>}
        {!failed && data === null && <p className="text-hud-muted">{t('loading')}</p>}
        {tab === 'general' && props && (
          <dl className="grid grid-cols-1 gap-x-8 gap-y-0.5 md:grid-cols-2">
            {kv('ratio', String(props.shareRatio ?? torrent.ratio))}{kv('size', fmtBytes(Number(props.totalSize ?? torrent.size), L))}
            {kv('downloaded', fmtBytes(Number(props.totalDownloaded ?? torrent.downloaded), L))}{kv('uploaded', fmtBytes(Number(props.totalUploaded ?? torrent.uploaded), L))}
            {kv('progress', fmtPct(torrent.progress, L))}{kv('eta', torrent.progress >= 1 ? '—' : fmtEta(torrent.eta))}
            {kv('seeds', `${props.seeds ?? torrent.numSeeds} (${props.seedsTotal ?? torrent.numComplete})`)}{kv('peers', `${props.peers ?? torrent.numLeechs} (${props.peersTotal ?? torrent.numIncomplete})`)}
            {kv('savePath', String(props.savePath || torrent.savePath || '—'))}{kv('category', torrent.category || '—')}
            {kv('tags', torrent.tags.join(', ') || '—')}{kv('added', fmtDate(Number(props.additionDate ?? torrent.addedOn), L))}
            {kv('completed', fmtDate(Number(props.completionDate ?? torrent.completionOn), L))}{kv('hash', torrent.hash)}
          </dl>
        )}
        {tab === 'trackers' && Array.isArray(data) && (
          <table className="w-full text-xs"><thead className="text-hud-muted"><tr>{['url', 'status', 'seeds', 'peers', 'message'].map((c) => <th key={c} className={cell}>{t(`inspector.cols.${c}`)}</th>)}</tr></thead>
            <tbody>{list.map((r, i) => <tr key={i} className="border-t border-hud-border/40"><td className={cell}>{String(r.url)}</td><td className={cell}>{t(`inspector.trackerStatus.${r.status}`, { defaultValue: String(r.status) })}</td><td className={cell}>{String(r.seeds)}</td><td className={cell}>{String(r.peers)}</td><td className={cell}>{String(r.message || '—')}</td></tr>)}</tbody></table>
        )}
        {tab === 'peers' && Array.isArray(data) && (
          list.length === 0 ? <p className="text-hud-muted">{t('inspector.noPeers')}</p> : (
            <table className="w-full text-xs"><thead className="text-hud-muted"><tr>{['ip', 'client', 'progress', 'dl', 'ul', 'flags'].map((c) => <th key={c} className={cell}>{t(`inspector.cols.${c}`)}</th>)}</tr></thead>
              <tbody>{list.map((r, i) => <tr key={i} className="border-t border-hud-border/40"><td className={cell}>{`${r.ip}:${r.port}`}</td><td className={cell}>{String(r.client)}</td><td className={cell}>{fmtPct(Number(r.progress), L)}</td><td className={cell}>{fmtSpeed(Number(r.dlSpeed), L)}</td><td className={cell}>{fmtSpeed(Number(r.upSpeed), L)}</td><td className={cell}>{String(r.flags)}</td></tr>)}</tbody></table>
          )
        )}
        {tab === 'files' && Array.isArray(data) && (
          <table className="w-full text-xs"><thead className="text-hud-muted"><tr>{['name', 'size', 'progress', 'priority'].map((c) => <th key={c} className={cell}>{t(`inspector.cols.${c}`)}</th>)}</tr></thead>
            <tbody>{list.map((r, i) => <tr key={i} className="border-t border-hud-border/40"><td className={`${cell} break-all`}>{String(r.name)}</td><td className={cell}>{fmtBytes(Number(r.size), L)}</td><td className={cell}>{fmtPct(Number(r.progress), L)}</td><td className={cell}>{t(`inspector.priority.${r.priority}`, { defaultValue: String(r.priority) })}</td></tr>)}</tbody></table>
        )}
      </div>
    </section>
  );
}
