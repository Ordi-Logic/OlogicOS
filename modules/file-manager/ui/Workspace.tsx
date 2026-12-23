// Gestionnaire de fichiers : une connexion sur toute la zone par défaut, second panneau (split vertical) à la demande.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, Icon, IconButton, useAuthRole, useOpenInstanceCreator, useOpenInstanceEditor, useUserEvents, useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import Pane, { type Location } from './Pane';
import { AccessDialog, TransferDialog } from './Dialogs';
import { MODULE_ID, base, type Conflict, type Storage, type Transfer } from './api';

const KINDS = ['module', 'mount', 'system', 'ssh'] as const;
const busy = (t: Transfer) => t.status === 'queued' || t.status === 'running';
const MIN_W = 140;
const MAX_W = 480;
type Pending = { move: boolean; from: { storage: string; paths: string[] }; to: Location };

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:file-manager');
  const allowed = useAuthRole(['admin', 'operator']);
  const admin = useAuthRole(['admin']);
  const openCreator = useOpenInstanceCreator();
  const openEditor = useOpenInstanceEditor();
  const [sideOpen, setSideOpen] = useState(() => localStorage.getItem('fm.side.open') !== '0');
  const [sideWidth, setSideWidth] = useState(() => Math.min(MAX_W, Math.max(MIN_W, Number(localStorage.getItem('fm.side.width')) || 208)));
  const [storages, setStorages] = useState<Storage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [panes, setPanes] = useState<(Location | null)[]>([null]);
  const [active, setActive] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  const [access, setAccess] = useState(false);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [tray, setTray] = useState(false);
  const wanted = useRef<string | null>(initialInstanceId ? `${MODULE_ID}:${initialInstanceId}` : null);

  const describe = useCallback((e: unknown) => {
    const code = e instanceof ApiError ? e.message : 'FAILED';
    return t(`errors.${code}`, { defaultValue: code });
  }, [t]);

  const loadStorages = useCallback(() => {
    apiFetch<{ storages: Storage[] }>(`${base}/storages`).then((r) => {
      setStorages(r.storages);
      const w = wanted.current;
      if (w && r.storages.some((s) => s.ref === w)) { wanted.current = null; setPanes((cur) => cur.map((p, i) => (i === 0 ? { storage: w, path: '' } : p))); }
    }).catch((e) => setError(describe(e)));
  }, [describe]);
  const loadTransfers = useCallback(() => {
    apiFetch<{ transfers: Transfer[] }>(`${base}/transfers`).then((r) => setTransfers(r.transfers)).catch(() => {});
  }, []);
  useEffect(() => { if (allowed) { loadStorages(); loadTransfers(); } }, [allowed, loadStorages, loadTransfers]);
  useWorkspaceHandoff(MODULE_ID, (h) => {
    if (!h.instanceId) return;
    wanted.current = `${MODULE_ID}:${h.instanceId}`;
    loadStorages();
  });
  // Les stockages changent hors de cette fenêtre (ajout d'une instance, droits) : relus au retour du focus.
  useEffect(() => {
    if (!allowed) return;
    window.addEventListener('focus', loadStorages);
    return () => window.removeEventListener('focus', loadStorages);
  }, [allowed, loadStorages]);

  useUserEvents(MODULE_ID, (e) => {
    if (e.type !== 'file-manager.transfer') return;
    const v = e.payload as unknown as Transfer;
    setTransfers((cur) => (cur.some((x) => x.id === v.id) ? cur.map((x) => (x.id === v.id ? v : x)) : [v, ...cur]));
    if (!busy(v)) setRefreshKey((k) => k + 1);
  });
  // Filet de sécurité sans temps réel (socket coupé) : relecture tant qu'un transfert est en cours.
  const running = transfers.filter(busy).length;
  const wasRunning = useRef(0);
  useEffect(() => {
    if (running < wasRunning.current) setRefreshKey((k) => k + 1);
    wasRunning.current = running;
    if (!running) return;
    const id = setInterval(loadTransfers, 3000);
    return () => clearInterval(id);
  }, [running, loadTransfers]);

  const toggleSide = () => setSideOpen((v) => { localStorage.setItem('fm.side.open', v ? '0' : '1'); return !v; });
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const x0 = e.clientX; const w0 = sideWidth; let w = w0;
    const move = (ev: PointerEvent) => { w = Math.min(MAX_W, Math.max(MIN_W, w0 + ev.clientX - x0)); setSideWidth(w); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); localStorage.setItem('fm.side.width', String(w)); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const resizeKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const w = Math.min(MAX_W, Math.max(MIN_W, sideWidth + (e.key === 'ArrowRight' ? 16 : -16)));
    setSideWidth(w); localStorage.setItem('fm.side.width', String(w));
  };
  const navigate = (index: number, loc: Location) => setPanes((cur) => cur.map((p, i) => (i === index ? loc : p)));
  const split = panes.length === 2;
  const toggleSplit = () => {
    if (split) { setPanes((cur) => [cur[0] ?? null]); setActive(0); }
    else { setPanes((cur) => [cur[0] ?? null, null]); setActive(1); }
  };

  const askTransfer = (index: number, move: boolean, paths: string[]) => {
    const src = panes[index];
    if (!src) return;
    const other = split ? panes[1 - index] : null;
    setPending({ move, from: { storage: src.storage, paths }, to: other ?? { storage: src.storage, path: src.path } });
  };
  const startTransfer = async (dest: Location, conflict: Conflict) => {
    if (!pending) return;
    const { move, from } = pending;
    setPending(null); setError(null);
    try {
      const v = await apiFetch<Transfer>(`${base}/transfers`, { method: 'POST', json: { from, to: dest, move, conflict } });
      setTransfers((cur) => (cur.some((x) => x.id === v.id) ? cur : [v, ...cur]));
      setTray(true);
    } catch (e) { setError(describe(e)); }
  };
  const cancel = (id: string) => { apiFetch(`${base}/transfers/${id}/cancel`, { method: 'POST', json: {} }).then(loadTransfers).catch((e) => setError(describe(e))); };

  if (!allowed) return <p className="p-4 text-sm text-hud-muted" role="alert">{t('forbidden')}</p>;

  return (
    <div className="relative flex h-full min-h-0 w-full" data-testid="fm-workspace">
      {sideOpen && <aside className="flex shrink-0 flex-col" style={{ width: sideWidth }} data-testid="fm-sidebar">
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {!storages.length && <p className="p-2 text-xs text-hud-muted">{t(admin ? 'sidebar.emptyAdmin' : 'sidebar.empty')}</p>}
          {KINDS.map((kind) => {
            const group = storages.filter((s) => s.kind === kind);
            if (!group.length) return null;
            return (
              <section key={kind} className="mb-3">
                <h3 className="hud-label mb-1 px-1">{t(`sidebar.${kind}`)}</h3>
                <ul className="flex flex-col gap-0.5">
                  {group.map((s) => (
                    <li key={s.ref} className="flex items-center gap-0.5">
                      <button type="button" data-testid="fm-storage" data-ref={s.ref} aria-current={panes[active]?.storage === s.ref}
                        onClick={() => navigate(active, { storage: s.ref, path: '' })}
                        className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-hud-accent/15 ${panes[active]?.storage === s.ref ? 'bg-hud-accent/20 text-hud-primary' : 'text-hud-text'}`}>
                        <Icon name={s.kind === 'ssh' ? 'server' : s.type === 'gridfs' ? 'database' : 'folder'} size={15} className="shrink-0" />
                        <span className="min-w-0 flex-1"><span className="block truncate">{s.name}</span><span className="block text-[10px] text-hud-muted">{t(`types.${s.type}`, { defaultValue: s.type })}{s.access === 'read' ? ` · ${t('pane.readOnly')}` : ''}</span></span>
                      </button>
                      {admin && s.kind === 'module' && s.ref.startsWith(`${MODULE_ID}:`) && (
                        <IconButton icon="sliders" label={t('sidebar.settings', { name: s.name })} data-testid="fm-storage-settings" onClick={() => openEditor(MODULE_ID, s.ref.slice(MODULE_ID.length + 1))} />
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
        {admin && (
          <div className="flex flex-col gap-1 border-t border-hud-border p-2">
            <Button onClick={() => openCreator(MODULE_ID)} data-testid="fm-add-storage"><Icon name="plus" size={14} />{t('sidebar.add')}</Button>
            <Button onClick={() => setAccess(true)} data-testid="fm-access"><Icon name="shield" size={14} />{t('sidebar.access')}</Button>
          </div>
        )}
      </aside>}
      {sideOpen && <div role="separator" aria-orientation="vertical" tabIndex={0} aria-label={t('sidebar.resize')} aria-valuenow={sideWidth} aria-valuemin={MIN_W} aria-valuemax={MAX_W}
        onPointerDown={startResize} onKeyDown={resizeKey} data-testid="fm-resize"
        className="w-1 shrink-0 cursor-col-resize border-r border-hud-border hover:bg-hud-accent/30 focus-visible:bg-hud-accent/40" />}
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-hud-border px-2 py-1">
          <IconButton icon="list" label={t(sideOpen ? 'sidebar.hide' : 'sidebar.show')} onClick={toggleSide} aria-pressed={sideOpen} data-testid="fm-sidebar-toggle" />
          <Button onClick={toggleSplit} aria-pressed={split} data-testid="fm-split">{t(split ? 'split.close' : 'split.open')}</Button>
          {split && <span className="text-xs text-hud-muted">{t('split.hint')}</span>}
          <span className="flex-1" />
          <Button onClick={() => { setTray((v) => !v); loadTransfers(); }} aria-pressed={tray} data-testid="fm-transfers">{t('transfer.tray')}{running ? ` (${running})` : ''}</Button>
        </div>
        {error && (
          <p className="flex items-center justify-between gap-2 border-b border-hud-danger bg-hud-danger/10 px-3 py-1 text-xs text-hud-danger" role="alert">
            {error}<IconButton icon="x" label={t('close')} onClick={() => setError(null)} />
          </p>
        )}
        <div className="grid min-h-0 flex-1 gap-px bg-hud-border" style={{ gridTemplateColumns: `repeat(${panes.length}, minmax(0, 1fr))` }}>
          {panes.map((loc, i) => (
            <Pane key={i} location={loc} storage={storages.find((s) => s.ref === loc?.storage) ?? null} active={active === i} split={split} refreshKey={refreshKey}
              onActivate={() => setActive(i)} onNavigate={(path) => loc && navigate(i, { storage: loc.storage, path })}
              onTransfer={(move, paths) => askTransfer(i, move, paths)}
              onDropFiles={(payload) => loc && setPending({ move: false, from: payload, to: loc })} />
          ))}
        </div>
        {tray && (
          <div className="max-h-48 shrink-0 overflow-auto border-t border-hud-border bg-hud-surface-strong p-2" data-testid="fm-tray">
            {!transfers.length && <p className="text-center text-xs text-hud-muted">{t('transfer.none')}</p>}
            <ul className="flex flex-col gap-1">
              {transfers.map((x) => (
                <li key={x.id} className="flex items-center gap-2 rounded-md border border-hud-border px-2 py-1 text-xs" data-testid="fm-transfer" data-status={x.status}>
                  <Icon name={x.move ? 'external' : 'copy'} size={14} className="shrink-0 text-hud-muted" />
                  <span className="min-w-0 flex-1 truncate" title={x.items.map((i) => i.from).join('\n')}>{x.items[0]?.from}{x.items.length > 1 ? ` +${x.items.length - 1}` : ''}</span>
                  {x.status === 'running' && x.current && x.current.totalBytes > 0 && <progress className="h-1.5 w-24 accent-[var(--hud-accent)]" max={x.current.totalBytes} value={x.current.bytes} />}
                  <span className={x.status === 'failed' ? 'text-hud-danger' : x.status === 'done' ? 'text-hud-ok' : 'text-hud-muted'}>
                    {t(`transfer.status.${x.status}`)}
                    {x.error && x.status === 'failed' ? ` — ${t(`errors.${x.error}`, { defaultValue: x.error })}` : ''}
                    {x.skipped ? ` · ${t('transfer.skipped', { count: x.skipped })}` : ''}
                  </span>
                  {busy(x) && <IconButton icon="x" label={t('cancel')} onClick={() => cancel(x.id)} />}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
      {pending && <TransferDialog move={pending.move} count={pending.from.paths.length} storages={storages} initial={pending.to} onSubmit={(dest, c) => void startTransfer(dest, c)} onClose={() => setPending(null)} />}
      {access && <AccessDialog onClose={() => { setAccess(false); loadStorages(); }} />}
    </div>
  );
}
