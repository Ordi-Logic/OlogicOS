import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, Button, inputClass } from '@ologicos/sdk';
import Dialog from './Dialog';
import { base, post, type Snapshot } from '../useQbit';

/** Suppression : `deleteFiles` explicite ; avec fichiers, confirmation renforcée (mot-clé traduit à saisir). */
export default function DeleteDialog({ instanceId, hashes, names, onClose, onDone }: {
  instanceId: string; hashes: string[]; names: string[]; onClose: () => void; onDone: (s: Snapshot | null) => void;
}) {
  const { t } = useTranslation('mod:qbittorrent');
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyword = t('delete.keyword');
  const armed = !deleteFiles || typed.trim() === keyword;

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const r = await post<{ snapshot: Snapshot | null }>(`${base(instanceId)}/torrents/delete`, { hashes, deleteFiles, ...(deleteFiles ? { confirm: true } : {}) });
      onDone(r.snapshot ?? null); onClose();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'error'); setBusy(false); }
  };

  return (
    <Dialog title={t('delete.title', { count: hashes.length })} onClose={onClose}>
      <p className="mb-2 break-words text-sm">{hashes.length === 1 ? names[0] : t('delete.many', { count: hashes.length })}</p>
      <label className="mb-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={deleteFiles} onChange={(e) => { setDeleteFiles(e.target.checked); setTyped(''); }} />{t('delete.withFiles')}</label>
      {deleteFiles && (
        <div className="mb-2 rounded border border-hud-danger p-2 text-sm" role="alert">
          <p className="mb-2 text-hud-danger">{t('delete.warning')}</p>
          <label className="flex flex-col gap-1"><span>{t('delete.typeToConfirm', { keyword })}</span>
            <input className={inputClass} value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t('delete.typeToConfirm', { keyword })} autoComplete="off" />
          </label>
        </div>
      )}
      {error && <p role="alert" className="mb-2 text-sm text-hud-danger">{t(`errors.${error}`, { defaultValue: error })}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button variant="danger" disabled={busy || !armed} onClick={() => void submit()} autoFocus>{t(deleteFiles ? 'delete.confirmFiles' : 'delete.confirm')}</Button>
      </div>
    </Dialog>
  );
}
