// Un panneau de navigation : une source, un dossier courant, la liste des fichiers et ses actions.
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, apiUpload, ApiError, Icon, IconButton, inputClass, useFileOpener, useIsPocket } from '@ologicos/sdk';
import { ConfirmDialog, NameDialog } from './Dialogs';
import { base, formatDate, formatSize, join, parentOf, q, type Entry, type Storage } from './api';

export interface Location { storage: string; path: string }
export interface DragPayload { storage: string; paths: string[] }
export const DRAG_TYPE = 'application/x-ologicos-files';

type Dialog = { kind: 'mkdir' } | { kind: 'rename'; entry: Entry } | { kind: 'delete'; paths: string[] } | { kind: 'overwrite'; file: File; path: string; resolve: (ok: boolean) => void };

export default function Pane({ location, storage, active, split, refreshKey, onActivate, onNavigate, onTransfer, onDropFiles }: {
  location: Location | null; storage: Storage | null; active: boolean; split: boolean; refreshKey: number;
  onActivate: () => void; onNavigate: (path: string) => void;
  onTransfer: (move: boolean, paths: string[]) => void; onDropFiles: (payload: DragPayload) => void;
}) {
  const { t, i18n } = useTranslation('mod:file-manager');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [upload, setUpload] = useState<{ name: string; pct: number } | null>(null);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const uploadAbort = useRef<AbortController | null>(null);
  const ref = location?.storage; const path = location?.path ?? '';
  const writable = storage?.access === 'write';
  const opener = useFileOpener();
  const pocket = useIsPocket();

  const describe = useCallback((e: unknown) => {
    const code = e instanceof ApiError ? e.message : 'FAILED';
    return t(`errors.${code}`, { defaultValue: code });
  }, [t]);

  const load = useCallback(async () => {
    if (!ref) return;
    const mine = ++seq.current;
    setLoading(true); setError(null);
    try {
      const r = await apiFetch<{ entries: Entry[] }>(`${base}/fs/list?${q({ storage: ref, path })}`);
      if (seq.current !== mine) return; // une navigation plus récente a gagné
      setEntries(r.entries);
    } catch (e) {
      if (seq.current !== mine) return;
      setEntries([]); setError(describe(e));
    } finally { if (seq.current === mine) setLoading(false); }
  }, [ref, path, describe]);

  useEffect(() => { setSelected(new Set()); setFilter(''); }, [ref, path]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  useEffect(() => () => uploadAbort.current?.abort(), []);

  const openFile = (e: Entry) => { if (ref && opener?.canOpen(e.name, e.size)) opener.open(ref, e.path); else void download(e); };

  const rows = useMemo(() => {
    const needle = filter.trim().toLocaleLowerCase();
    return entries.filter((e) => !needle || e.name.toLocaleLowerCase().includes(needle))
      .sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.name.localeCompare(b.name, i18n.language, { numeric: true }));
  }, [entries, filter, i18n.language]);
  const chosen = rows.filter((e) => selected.has(e.path));
  const toggle = (p: string) => setSelected((cur) => { const n = new Set(cur); if (!n.delete(p)) n.add(p); return n; });

  const mutate = async (url: string, json: Record<string, unknown>) => {
    setDialog(null); setError(null);
    let failure: string | null = null;
    try { await apiFetch(`${base}/fs/${url}`, { method: 'POST', json: { storage: ref, ...json } }); }
    catch (e) { failure = describe(e); }
    setSelected(new Set());
    await load();
    if (failure) setError(failure);
  };

  const uploadFiles = async (files: File[]) => {
    if (!ref || !writable || !files.length || uploadAbort.current) return;
    const ac = new AbortController();
    uploadAbort.current = ac;
    let failure: string | null = null;
    for (const file of files) {
      const target = join(path, file.name);
      const send = (overwrite: boolean) => apiUpload(`${base}/fs/upload?${q({ storage: ref, path: target, overwrite: String(overwrite) })}`, file, {
        signal: ac.signal, onProgress: (sent, total) => setUpload({ name: file.name, pct: total ? Math.round((sent / total) * 100) : 0 }),
      });
      setUpload({ name: file.name, pct: 0 });
      try {
        try { await send(false); } catch (e) {
          if (!(e instanceof ApiError && e.message === 'EXISTS')) throw e;
          const ok = await new Promise<boolean>((resolve) => setDialog({ kind: 'overwrite', file, path: target, resolve }));
          setDialog(null);
          if (ok) await send(true);
        }
      } catch (e) {
        if ((e as Error).name === 'AbortError') break;
        failure = `${file.name} : ${describe(e)}`;
      }
    }
    uploadAbort.current = null;
    setUpload(null);
    await load();
    if (failure) setError(failure);
  };

  const download = async (entry: Entry) => {
    setError(null);
    try {
      const r = await apiFetch<{ url: string }>(`${base}/fs/download-ticket`, { method: 'POST', json: { storage: ref, path: entry.path } });
      const a = document.createElement('a');
      a.href = r.url; a.download = entry.name; a.click();
    } catch (e) { setError(describe(e)); }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault(); setOver(false); onActivate();
    if (!writable) return;
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (raw) {
      try {
        const payload = JSON.parse(raw) as DragPayload;
        if (payload.storage === ref && payload.paths.every((p) => parentOf(p) === path)) return; // déposé là d'où ça vient
        onDropFiles(payload);
      } catch { /* charge étrangère */ }
    } else if (e.dataTransfer.files.length) void uploadFiles([...e.dataTransfer.files]);
  };

  if (!location || !storage) {
    return <div className="grid h-full place-items-center p-6 text-center text-sm text-hud-muted" onMouseDown={onActivate} data-testid="fm-pane-empty">{t('pane.pick')}</div>;
  }

  const crumbs = path ? path.split('/') : [];
  return (
    <div className={`relative flex h-full min-h-0 min-w-0 flex-col bg-hud-surface ${split && active ? 'ring-1 ring-inset ring-hud-accent' : ''}`} onMouseDown={onActivate} data-testid="fm-pane">
      <div className="flex items-center gap-1 border-b border-hud-border px-2 py-1">
        <IconButton icon="chevronUp" label={t('actions.up')} disabled={!path} onClick={() => onNavigate(parentOf(path))} />
        <nav className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto text-sm" aria-label={t('pane.breadcrumb')}>
          <button type="button" className="shrink-0 rounded px-1 font-medium text-hud-primary hover:bg-hud-accent/15" onClick={() => onNavigate('')}>{storage.name}</button>
          {crumbs.map((c, i) => (
            <span key={`${i}-${c}`} className="flex shrink-0 items-center gap-0.5">
              <span className="text-hud-muted">/</span>
              <button type="button" className="rounded px-1 hover:bg-hud-accent/15" onClick={() => onNavigate(crumbs.slice(0, i + 1).join('/'))}>{c}</button>
            </span>
          ))}
        </nav>
        {!writable && <span className="shrink-0 rounded border border-hud-warn px-1.5 text-[10px] text-hud-warn">{t('pane.readOnly')}</span>}
        <input className={`${inputClass} !w-32 !py-0.5 text-xs`} placeholder={t('pane.filter')} aria-label={t('pane.filter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="flex items-center gap-1 border-b border-hud-border px-2 py-1">
        <IconButton icon="plus" label={t('actions.mkdir')} disabled={!writable} onClick={() => setDialog({ kind: 'mkdir' })} data-testid="fm-mkdir" />
        <IconButton icon="upload" label={t('actions.upload')} disabled={!writable || !!upload} onClick={() => input.current?.click()} />
        <input ref={input} type="file" multiple hidden data-testid="fm-file-input" onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; void uploadFiles(files); }} />
        <IconButton icon="download" label={t('actions.download')} disabled={chosen.length !== 1 || chosen[0]?.type !== 'file'} onClick={() => chosen[0] && void download(chosen[0])} data-testid="fm-download" />
        {opener && <IconButton icon="file" label={t('actions.edit')} disabled={chosen.length !== 1 || chosen[0]?.type !== 'file'} onClick={() => ref && chosen[0] && opener.open(ref, chosen[0].path)} data-testid="fm-edit" />}
        <IconButton icon="edit" label={t('actions.rename')} disabled={!writable || chosen.length !== 1} onClick={() => chosen[0] && setDialog({ kind: 'rename', entry: chosen[0] })} data-testid="fm-rename" />
        <IconButton icon="copy" label={t('actions.copyTo')} disabled={!chosen.length} onClick={() => { onTransfer(false, chosen.map((e) => e.path)); setSelected(new Set()); }} data-testid="fm-copy" />
        <IconButton icon="external" label={t('actions.moveTo')} disabled={!writable || !chosen.length} onClick={() => { onTransfer(true, chosen.map((e) => e.path)); setSelected(new Set()); }} data-testid="fm-move" />
        <IconButton icon="trash" label={t('actions.delete')} disabled={!writable || !chosen.length} onClick={() => setDialog({ kind: 'delete', paths: chosen.map((e) => e.path) })} data-testid="fm-delete" />
        <span className="flex-1" />
        {!!chosen.length && <span className="text-xs text-hud-muted">{t('pane.selected', { count: chosen.length })}</span>}
        <IconButton icon="refresh" label={t('actions.refresh')} onClick={() => void load()} />
      </div>
      {error && <p className="border-b border-hud-danger bg-hud-danger/10 px-3 py-1 text-xs text-hud-danger" role="alert">{error}</p>}
      {upload && (
        <div className="flex items-center gap-2 border-b border-hud-border px-3 py-1 text-xs" role="status">
          <span className="min-w-0 flex-1 truncate">{t('pane.uploading', { name: upload.name, pct: upload.pct })}</span>
          <IconButton icon="x" label={t('cancel')} onClick={() => uploadAbort.current?.abort()} />
        </div>
      )}
      <div className={`@container min-h-0 flex-1 overflow-auto ${over ? 'bg-hud-accent/10' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop} data-testid="fm-drop">
        <table className="w-full table-fixed text-sm">
          <thead className="sticky top-0 bg-hud-surface-strong text-left text-xs text-hud-muted">
            <tr>
              <th className="w-8 px-2 py-1"><input type="checkbox" aria-label={t('pane.selectAll')} checked={!!rows.length && chosen.length === rows.length} onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.path)) : new Set())} /></th>
              <th className="px-2 py-1 font-medium">{t('pane.name')}</th>
              <th className="hidden w-24 px-2 py-1 text-right font-medium @xs:table-cell">{t('pane.size')}</th>
              <th className="hidden w-36 px-2 py-1 font-medium @lg:table-cell">{t('pane.modified')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.path} data-testid="fm-row" data-name={e.name} aria-selected={selected.has(e.path)}
                className={`cursor-default border-b border-hud-border/50 hover:bg-hud-accent/10 ${selected.has(e.path) ? 'bg-hud-accent/15' : ''}`}
                draggable onDragStart={(ev) => ev.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ storage: ref, paths: selected.has(e.path) ? chosen.map((x) => x.path) : [e.path] }))}
                onDoubleClick={() => {
                  if (e.type === 'dir') onNavigate(e.path);
                  else if (e.type === 'file') openFile(e);
                }}>
                <td className="px-2 py-1"><input type="checkbox" aria-label={t('pane.select', { name: e.name })} checked={selected.has(e.path)} onChange={() => toggle(e.path)} /></td>
                <td className="px-2 py-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon name={e.type === 'dir' ? 'folder' : e.type === 'link' ? 'external' : 'file'} size={15} className={e.type === 'dir' ? 'text-hud-accent' : 'text-hud-muted'} />
                    {e.type === 'dir'
                      ? <button type="button" className="min-w-0 truncate text-left hover:underline" onClick={() => onNavigate(e.path)}>{e.name}</button>
                      : pocket && e.type === 'file'
                      // Écran tactile : pas de double-clic, un toucher sur le nom ouvre (ou télécharge) le fichier.
                      ? <button type="button" className="min-w-0 truncate text-left" onClick={() => openFile(e)}>{e.name}</button>
                      : <span className="min-w-0 truncate" title={e.name}>{e.name}</span>}
                  </span>
                </td>
                <td className="hidden px-2 py-1 text-right tabular-nums text-hud-muted @xs:table-cell">{e.type === 'file' ? formatSize(e.size, i18n.language) : '—'}</td>
                <td className="hidden truncate px-2 py-1 text-hud-muted @lg:table-cell">{formatDate(e.modifiedAt, i18n.language)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && !error && <p className="p-6 text-center text-sm text-hud-muted">{t(loading ? 'pane.loading' : filter ? 'pane.noMatch' : 'pane.empty')}</p>}
      </div>
      {dialog?.kind === 'mkdir' && <NameDialog title={t('actions.mkdir')} confirm={t('actions.create')} onClose={() => setDialog(null)} onSubmit={(name) => void mutate('mkdir', { path: join(path, name) })} />}
      {dialog?.kind === 'rename' && <NameDialog title={t('actions.rename')} initial={dialog.entry.name} confirm={t('actions.rename')} onClose={() => setDialog(null)} onSubmit={(name) => void mutate('rename', { from: dialog.entry.path, to: join(path, name) })} />}
      {dialog?.kind === 'delete' && <ConfirmDialog danger title={t('actions.delete')} message={t('dialog.deleteMessage', { count: dialog.paths.length })} confirm={t('actions.delete')} onClose={() => setDialog(null)} onConfirm={() => void mutate('delete', { paths: dialog.paths })} />}
      {dialog?.kind === 'overwrite' && <ConfirmDialog danger title={t('dialog.overwriteTitle')} message={t('dialog.overwriteMessage', { name: dialog.file.name })} confirm={t('dialog.overwrite')} onClose={() => dialog.resolve(false)} onConfirm={() => dialog.resolve(true)} />}
    </div>
  );
}
