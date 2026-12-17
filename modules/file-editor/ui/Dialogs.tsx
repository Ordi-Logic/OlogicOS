// Dialogues de l'éditeur : confirmation, conflit, et choix d'un fichier (ouvrir / enregistrer sous).
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, Icon, inputClass } from '@ologicos/sdk';
import { base, join, parentOf, q, type Entry, type Storage } from './api';

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="absolute inset-0 z-30 flex items-start justify-center bg-hud-bg/70 p-6">
      <div role="dialog" aria-modal="true" aria-label={title} className="flex max-h-full w-[30rem] max-w-full flex-col gap-3 rounded-lg border border-hud-border bg-hud-surface-strong p-4 shadow-hud-glow">
        <h3 className="hud-label !text-hud-primary">{title}</h3>
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog({ title, message, confirm, onConfirm, onClose }: { title: string; message: string; confirm: string; onConfirm: () => void; onClose: () => void }) {
  const { t } = useTranslation('mod:file-editor');
  return (
    <Sheet title={title} onClose={onClose}>
      <p className="text-sm text-hud-text">{message}</p>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button variant="danger" onClick={onConfirm} data-testid="fe-confirm">{confirm}</Button>
      </div>
    </Sheet>
  );
}

export function ConflictDialog({ name, onReload, onOverwrite, onClose }: { name: string; onReload: () => void; onOverwrite: () => void; onClose: () => void }) {
  const { t } = useTranslation('mod:file-editor');
  return (
    <Sheet title={t('conflict.title')} onClose={onClose}>
      <p className="text-sm text-hud-text">{t('conflict.message', { name })}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button onClick={onReload} data-testid="fe-conflict-reload">{t('conflict.reload')}</Button>
        <Button variant="danger" onClick={onOverwrite} data-testid="fe-conflict-overwrite">{t('conflict.overwrite')}</Button>
      </div>
    </Sheet>
  );
}

/** Navigateur de stockages : `open` choisit un fichier existant, `save` un dossier accessible en écriture + un nom. */
export function FileDialog({ mode, initialName = '', initial, onPick, onClose }: {
  mode: 'open' | 'save'; initialName?: string; initial?: { storage: string; path: string } | null;
  onPick: (storage: string, path: string) => void; onClose: () => void;
}) {
  const { t } = useTranslation('mod:file-editor');
  const save = mode === 'save';
  const [storages, setStorages] = useState<Storage[] | null>(null);
  const [storage, setStorage] = useState(initial?.storage ?? '');
  const [dir, setDir] = useState(initial?.path ?? '');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const describe = useCallback((e: unknown) => {
    const code = e instanceof ApiError ? e.message : 'FAILED';
    return t(`errors.${code}`, { defaultValue: code });
  }, [t]);

  useEffect(() => {
    apiFetch<{ storages: Storage[] }>(`${base}/storages`).then((r) => {
      const usable = r.storages.filter((s) => !save || s.access === 'write');
      setStorages(usable);
      setStorage((cur) => (usable.some((s) => s.ref === cur) ? cur : (usable[0]?.ref ?? '')));
    }, (e) => { setStorages([]); setError(describe(e)); });
  }, [save, describe]);

  useEffect(() => {
    if (!storage || !storages?.some((s) => s.ref === storage)) return;
    let stale = false;
    setEntries([]); setError(null);
    apiFetch<{ entries: Entry[] }>(`${base}/fs/list?${q({ storage, path: dir })}`).then((r) => {
      if (!stale) setEntries(r.entries.filter((e) => e.type !== 'link').sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.name.localeCompare(b.name, undefined, { numeric: true })));
    }, (e) => { if (!stale) setError(describe(e)); });
    return () => { stale = true; };
  }, [storage, storages, dir, describe]);

  const value = name.trim();
  const valid = !!storage && !!value && value !== '.' && value !== '..' && !/[/\\]/.test(value);
  const submit = (e: FormEvent) => { e.preventDefault(); if (save && valid) onPick(storage, join(dir, value)); };
  return (
    <Sheet title={t(save ? 'dialog.saveAs' : 'dialog.open')} onClose={onClose}>
      {storages && !storages.length && !error && <p className="text-sm text-hud-muted">{t(save ? 'dialog.noWritable' : 'dialog.noStorage')}</p>}
      {!!storages?.length && (
        <>
          <label className="flex flex-col gap-1 text-sm">{t('dialog.storage')}
            <select className={inputClass} value={storage} onChange={(e) => { setStorage(e.target.value); setDir(''); }} data-testid="fe-dialog-storage">
              {storages.map((s) => <option key={s.ref} value={s.ref}>{s.name}</option>)}
            </select>
          </label>
          <div className="flex items-center gap-2 text-xs text-hud-muted">
            <Button onClick={() => setDir(parentOf(dir))} disabled={!dir} aria-label={t('dialog.up')}><Icon name="chevronUp" size={14} /></Button>
            <span className="min-w-0 truncate">/{dir}</span>
          </div>
          <ul className="min-h-24 flex-1 overflow-y-auto rounded-md border border-hud-border p-1">
            {entries.map((e) => (
              <li key={e.path}>
                <button type="button" data-testid="fe-dialog-entry" data-name={e.name}
                  onClick={() => (e.type === 'dir' ? setDir(e.path) : save ? setName(e.name) : onPick(storage, e.path))}
                  className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-hud-accent/15">
                  <Icon name={e.type === 'dir' ? 'folder' : 'file'} size={14} className={e.type === 'dir' ? 'text-hud-accent' : 'text-hud-muted'} />
                  <span className="min-w-0 truncate">{e.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p className="text-xs text-hud-danger" role="alert">{error}</p>}
      <form onSubmit={submit} className="flex flex-col gap-3">
        {save && !!storages?.length && (
          <label className="flex flex-col gap-1 text-sm">{t('dialog.name')}
            <input className={inputClass} autoFocus value={name} onChange={(e) => setName(e.target.value)} data-testid="fe-dialog-name" />
          </label>
        )}
        {save && value && !valid && storage && <p className="text-xs text-hud-danger" role="alert">{t('dialog.invalidName')}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('cancel')}</Button>
          {save && <Button type="submit" variant="primary" disabled={!valid} data-testid="fe-dialog-submit">{t('actions.save')}</Button>}
        </div>
      </form>
    </Sheet>
  );
}
