import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { inputClass } from '@ologicos/sdk';
import ConfirmDialog from './ConfirmDialog';
import { base, errText, post, useAction } from '../useTruenas';

const defaultName = () => `manual-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 13)}`;
const VALID = /^[A-Za-z0-9_.:-]{1,200}$/;

/** Création d'un snapshot ZFS manuel : nom validé comme côté serveur, option récursive. */
export default function SnapshotDialog({ instanceId, dataset, onDone, onCancel }: { instanceId: string; dataset: string; onDone: (id: string) => void; onCancel: () => void }) {
  const { t } = useTranslation('mod:truenas');
  const [name, setName] = useState(defaultName);
  const [recursive, setRecursive] = useState(false);
  const { run, busy, error } = useAction();
  const ok = VALID.test(name);
  const submit = async () => {
    const r = await run(() => post<{ id: string }>(`${base(instanceId)}/snapshots`, { dataset, name, recursive }));
    if (r) onDone(r.id);
  };
  return (
    <ConfirmDialog title={t('snapshots.createTitle')} warning={t('snapshots.createBody', { dataset })} confirmLabel={t('create')} busy={busy || !ok} onConfirm={() => void submit()} onCancel={onCancel}>
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('snapshots.newName')}</span>
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!ok} />
      </label>
      <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />{t('snapshots.recursive')}</label>
      {error && <p role="alert" className="mt-2 text-xs text-hud-danger">{errText(t, error)}</p>}
    </ConfirmDialog>
  );
}
