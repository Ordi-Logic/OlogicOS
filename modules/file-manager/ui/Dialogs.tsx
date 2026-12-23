// Fenêtres de dialogue du gestionnaire : saisie d'un nom, confirmation, choix d'une destination, droits d'accès.
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, Icon, inputClass } from '@ologicos/sdk';
import { base, join, parentOf, q, type Access, type Conflict, type Entry, type Storage } from './api';

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="absolute inset-0 z-30 flex items-start justify-center bg-hud-bg/70 p-6">
      <div role="dialog" aria-modal="true" aria-label={title} className="flex max-h-full w-[28rem] max-w-full flex-col gap-3 rounded-lg border border-hud-border bg-hud-surface-strong p-4 shadow-hud-glow">
        <h3 className="hud-label !text-hud-primary">{title}</h3>
        {children}
      </div>
    </div>
  );
}

export function NameDialog({ title, initial = '', confirm, onSubmit, onClose }: { title: string; initial?: string; confirm: string; onSubmit: (name: string) => void; onClose: () => void }) {
  const { t } = useTranslation('mod:file-manager');
  const [name, setName] = useState(initial);
  const value = name.trim();
  const valid = !!value && value !== '.' && value !== '..' && !/[/\\]/.test(value);
  const submit = (e: FormEvent) => { e.preventDefault(); if (valid) onSubmit(value); };
  return (
    <Sheet title={title} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">{t('dialog.name')}
          <input className={inputClass} autoFocus value={name} onChange={(e) => setName(e.target.value)} data-testid="fm-name-input" />
        </label>
        {value && !valid && <p className="text-xs text-hud-danger" role="alert">{t('dialog.invalidName')}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!valid} data-testid="fm-name-submit">{confirm}</Button>
        </div>
      </form>
    </Sheet>
  );
}

export function ConfirmDialog({ title, message, confirm, danger, onConfirm, onClose }: { title: string; message: string; confirm: string; danger?: boolean; onConfirm: () => void; onClose: () => void }) {
  const { t } = useTranslation('mod:file-manager');
  return (
    <Sheet title={title} onClose={onClose}>
      <p className="text-sm text-hud-text">{message}</p>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} data-testid="fm-confirm">{confirm}</Button>
      </div>
    </Sheet>
  );
}

/** Copier / déplacer : choix du stockage et du dossier de destination (pré-remplis en mode split) et de la règle de conflit. */
export function TransferDialog({ move, count, storages, initial, onSubmit, onClose }: {
  move: boolean; count: number; storages: Storage[]; initial: { storage: string; path: string };
  onSubmit: (dest: { storage: string; path: string }, conflict: Conflict) => void; onClose: () => void;
}) {
  const { t } = useTranslation('mod:file-manager');
  const writable = storages.filter((s) => s.access === 'write');
  const [storage, setStorage] = useState(writable.some((s) => s.ref === initial.storage) ? initial.storage : (writable[0]?.ref ?? ''));
  const [path, setPath] = useState(initial.path);
  const [conflict, setConflict] = useState<Conflict>('rename');
  const [dirs, setDirs] = useState<Entry[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!storage) return;
    let live = true;
    setError(null);
    apiFetch<{ entries: Entry[] }>(`${base}/fs/list?${q({ storage, path })}`)
      .then((r) => { if (live) setDirs(r.entries.filter((e) => e.type === 'dir').sort((a, b) => a.name.localeCompare(b.name))); })
      .catch((e) => { if (live) { setDirs([]); setError(e instanceof ApiError ? e.message : 'FAILED'); } });
    return () => { live = false; };
  }, [storage, path]);
  return (
    <Sheet title={t(move ? 'transfer.moveTitle' : 'transfer.copyTitle', { count })} onClose={onClose}>
      <label className="flex flex-col gap-1 text-sm">{t('transfer.destination')}
        <select className={inputClass} value={storage} onChange={(e) => { setStorage(e.target.value); setPath(''); }} data-testid="fm-dest-storage">
          {writable.map((s) => <option key={s.ref} value={s.ref}>{s.name}</option>)}
        </select>
      </label>
      {!writable.length && <p className="text-xs text-hud-warn">{t('transfer.noWritable')}</p>}
      <div className="flex min-h-0 flex-col gap-1">
        <code className="truncate text-xs text-hud-muted">/{path}</code>
        <ul className="h-40 overflow-auto rounded-md border border-hud-border text-sm">
          {path && <li><button type="button" className="w-full px-2 py-1 text-left hover:bg-hud-accent/15" onClick={() => setPath(parentOf(path))}>..</button></li>}
          {dirs.map((d) => <li key={d.path}><button type="button" className="flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-hud-accent/15" onClick={() => setPath(join(path, d.name))}><Icon name="folder" size={14} />{d.name}</button></li>)}
        </ul>
        {error && <p className="text-xs text-hud-danger" role="alert">{t(`errors.${error}`, { defaultValue: error })}</p>}
      </div>
      <label className="flex flex-col gap-1 text-sm">{t('transfer.conflict')}
        <select className={inputClass} value={conflict} onChange={(e) => setConflict(e.target.value as Conflict)} data-testid="fm-conflict">
          {(['rename', 'skip', 'overwrite'] as const).map((c) => <option key={c} value={c}>{t(`transfer.conflicts.${c}`)}</option>)}
        </select>
      </label>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button variant="primary" disabled={!storage || !!error} onClick={() => onSubmit({ storage, path }, conflict)} data-testid="fm-transfer-submit">{t(move ? 'actions.move' : 'actions.copy')}</Button>
      </div>
    </Sheet>
  );
}

interface Policy { ref: string; kind: string; name: string; type: string; operator: Access; ai: Access; serve: 'none' | 'read' }
const LEVELS: Access[] = ['none', 'read', 'write'];

/** Droits opérateur / IA des sources qui n'appartiennent pas au module (connecteurs système, machines SSH). Admin uniquement. */
export function AccessDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('mod:file-manager');
  const [rows, setRows] = useState<Policy[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    apiFetch<{ sources: Policy[] }>('/api/system/storage/access').then((r) => setRows(r.sources)).catch((e) => setError(e instanceof ApiError ? e.message : 'FAILED'));
  }, []);
  useEffect(load, [load]);
  const save = (row: Policy, patch: Partial<Policy>) => {
    const next = { ...row, ...patch };
    setRows((cur) => cur?.map((r) => (r.ref === row.ref ? next : r)) ?? null);
    apiFetch('/api/system/storage/access', { method: 'PUT', json: { ref: row.ref, operator: next.operator, ai: next.ai, serve: next.serve } })
      .catch((e) => { setError(e instanceof ApiError ? e.message : 'FAILED'); load(); });
  };
  const select = (row: Policy, key: 'operator' | 'ai' | 'serve') => (
    <select className={inputClass} aria-label={`${row.name} — ${t(`access.${key}`)}`} value={row[key]} onChange={(e) => save(row, { [key]: e.target.value as Access })}>
      {(key === 'serve' ? LEVELS.filter((l) => l !== 'write') : LEVELS).map((l) => <option key={l} value={l}>{t(`access.levels.${l}`)}</option>)}
    </select>
  );
  return (
    <Sheet title={t('access.title')} onClose={onClose}>
      <p className="text-xs text-hud-muted">{t('access.hint')}</p>
      {rows && !rows.length && <p className="text-sm text-hud-muted">{t('access.empty')}</p>}
      <div className="flex min-h-0 flex-col gap-2 overflow-auto">
        {rows?.map((row) => (
          <fieldset key={row.ref} className="rounded-md border border-hud-border p-2">
            <legend className="px-1 text-sm">{row.name} <span className="text-hud-muted">({t(`types.${row.type}`)})</span></legend>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <label className="flex flex-col gap-1">{t('access.operator')}{select(row, 'operator')}</label>
              <label className="flex flex-col gap-1">{t('access.ai')}{select(row, 'ai')}</label>
              {row.kind !== 'mount' && <label className="flex flex-col gap-1">{t('access.serve')}{select(row, 'serve')}</label>}
            </div>
          </fieldset>
        ))}
      </div>
      {error && <p className="text-xs text-hud-danger" role="alert">{error}</p>}
      <div className="flex justify-end"><Button onClick={onClose}>{t('close')}</Button></div>
    </Sheet>
  );
}
