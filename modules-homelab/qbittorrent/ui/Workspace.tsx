import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import { applyView, base, connClass, errText, fmtBytes, fmtSpeed, MODULE, post, useAction, useHistory, useSnapshot, type Snapshot, type SortKey, type View } from './useQbit';
import Sidebar from './components/Sidebar';
import TorrentTable from './components/TorrentTable';
import Inspector from './components/Inspector';
import BandwidthChart from './components/BandwidthChart';
import AddDialog from './components/AddDialog';
import DeleteDialog from './components/DeleteDialog';

const DEFAULT_VIEW: View = { filter: 'all', category: null, tag: null, search: '', sort: 'name', dir: 'asc' };

function One({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:qbittorrent');
  const { snapshot, setSnapshot, error, status, lastEventAt, refresh } = useSnapshot(instanceId);
  const samples = useHistory(instanceId, snapshot);
  const canAct = useAuthRole(['admin', 'operator']);
  const { run, busy, error: actionError } = useAction();
  const [view, setView] = useState<View>(DEFAULT_VIEW);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [inspected, setInspected] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'add' | 'delete' | null>(null);
  const live = lastEventAt > 0 && Date.now() - lastEventAt < 3 * 60_000;
  const s = snapshot?.server;

  const rows = useMemo(() => (snapshot ? applyView(snapshot.torrents ?? [], view) : []), [snapshot, view]);
  const byHash = useMemo(() => new Map((snapshot?.torrents ?? []).map((x) => [x.hash, x])), [snapshot]);
  const chosen = [...selected].filter((h) => byHash.has(h)); // sélection purgée des torrents disparus
  const inspectedTorrent = inspected ? byHash.get(inspected) : undefined;

  const apply = (r: { snapshot?: Snapshot | null } | undefined) => { if (r?.snapshot) setSnapshot(r.snapshot); };
  const act = async (path: string, body?: unknown) => apply(await run(() => post<{ snapshot: Snapshot | null }>(`${base(instanceId)}/${path}`, body)));
  const sort = (k: SortKey) => setView((v) => ({ ...v, sort: k, dir: v.sort === k && v.dir === 'asc' ? 'desc' : 'asc' }));
  const toggle = (h: string) => setSelected((cur) => { const n = new Set(cur); if (n.has(h)) n.delete(h); else n.add(h); return n; });
  const toggleAll = () => setSelected((cur) => (rows.length > 0 && rows.every((r) => cur.has(r.hash)) ? new Set() : new Set(rows.map((r) => r.hash))));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3" data-testid="qbit-topbar">
        <StatusDot status={status} />
        {s && <span className={`text-xs ${connClass[s.connectionStatus]}`}>{t(`network.${s.connectionStatus}`)}</span>}
        <span className={`text-xs ${live ? 'text-hud-ok' : 'text-hud-muted'}`}>{live ? t('live.on') : t('live.off')}</span>
        <span className="text-sm tabular-nums" data-testid="qbit-dl">↓ {fmtSpeed(s?.dlSpeed, i18n.language)}</span>
        <span className="text-sm tabular-nums" data-testid="qbit-ul">↑ {fmtSpeed(s?.upSpeed, i18n.language)}</span>
        <span className="text-xs text-hud-muted" data-testid="qbit-free">{t('widget.free')} {fmtBytes(s?.freeSpace, i18n.language)}</span>
        <span className="ml-auto flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-sm" title={t('widget.turtleHint')}>
            <input type="checkbox" role="switch" checked={s?.altSpeed ?? false} disabled={!canAct || busy || !s} data-testid="qbit-turtle-switch"
              onChange={(e) => void act('transfer/toggle-alt-speed', { enabled: e.target.checked })} />{t('topbar.turtle')}
          </label>
          {canAct && <Button variant="primary" onClick={() => setDialog('add')} disabled={!snapshot}>{t('topbar.add')}</Button>}
          <Button onClick={() => void refresh()}>{t('refresh')}</Button>
        </span>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {actionError && <p role="alert" className="w-full text-sm text-hud-danger">{errText(t, actionError)}</p>}
        {snapshot?.status === 'down' && <p role="alert" className="w-full text-sm text-hud-danger">{t('widget.offline')}</p>}
      </div>
      {!snapshot?.server ? <p className="text-sm text-hud-muted">{snapshot?.error ? errText(t, snapshot.error) : t('loading')}</p> : (
        <>
          <BandwidthChart samples={samples} />
          <div className="flex min-h-0 flex-1 gap-3">
            <Sidebar snapshot={snapshot} view={view} onChange={(p) => setView((v) => ({ ...v, ...p }))} />
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <input type="search" className="w-56 rounded-md border border-hud-border bg-transparent px-2 py-1 text-sm" aria-label={t('table.search')} placeholder={t('table.search')}
                  value={view.search} onChange={(e) => setView((v) => ({ ...v, search: e.target.value }))} />
                <span className="text-xs text-hud-muted">{t('table.count', { shown: rows.length, total: snapshot.counts.total })}</span>
                {canAct && (
                  <span className="ml-auto flex items-center gap-2" role="toolbar" aria-label={t('bulk.label')}>
                    <span className="text-xs text-hud-muted">{t('bulk.selected', { count: chosen.length })}</span>
                    <Button disabled={!chosen.length || busy} onClick={() => void act('torrents/resume', { hashes: chosen })}>{t('bulk.resume')}</Button>
                    <Button disabled={!chosen.length || busy} onClick={() => void act('torrents/pause', { hashes: chosen })}>{t('bulk.pause')}</Button>
                    <Button variant="danger" disabled={!chosen.length || busy} onClick={() => setDialog('delete')}>{t('bulk.delete')}</Button>
                    <Button disabled={busy} onClick={() => void act('transfer/resume-all')}>{t('bulk.resumeAll')}</Button>
                    <Button disabled={busy} onClick={() => void act('transfer/pause-all')}>{t('bulk.pauseAll')}</Button>
                  </span>
                )}
              </div>
              <TorrentTable rows={rows} view={view} selected={selected} inspected={inspected} onSort={sort} onSelect={toggle} onToggleAll={toggleAll} onInspect={setInspected} />
              {inspectedTorrent && <Inspector instanceId={instanceId} torrent={inspectedTorrent} onClose={() => setInspected(null)} />}
            </div>
          </div>
        </>
      )}
      {dialog === 'add' && snapshot && <AddDialog instanceId={instanceId} categories={Object.keys(snapshot.categories)} onClose={() => setDialog(null)} onDone={(sn) => apply({ snapshot: sn })} />}
      {dialog === 'delete' && <DeleteDialog instanceId={instanceId} hashes={chosen} names={chosen.map((h) => byHash.get(h)?.name ?? h)} onClose={() => setDialog(null)} onDone={(sn) => { apply({ snapshot: sn }); setSelected(new Set()); }} />}
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:qbittorrent');
  const { data = [] } = useInstances(MODULE);
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  useWorkspaceHandoff(MODULE, (h) => { if (h.instanceId) setId(h.instanceId); });
  const current = id ?? data[0]?.id;
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId={MODULE} value={current} onChange={setId} /></div>
      </div>
      {current ? <One key={current} instanceId={current} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
