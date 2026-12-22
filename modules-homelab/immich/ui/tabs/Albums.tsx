import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, fmtNum, send, useAction, useList, type Album } from '../useImmich';

export default function Albums({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t, i18n } = useTranslation('mod:immich');
  const { items, error: loadErr, reload } = useList<Album>(instanceId, 'albums', 'albums');
  const { run, busy, error } = useAction();
  const [name, setName] = useState('');
  const [del, setDel] = useState<Album | null>(null);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const r = await run(() => send('POST', `${base(instanceId)}/albums`, { name: name.trim() }));
    if (r) { setName(''); void reload(); }
  };
  const remove = async () => {
    if (!del) return;
    await run(() => send('DELETE', `${base(instanceId)}/albums/${encodeURIComponent(del.id)}`));
    setDel(null); void reload();
  };
  return (
    <div className="flex flex-col gap-3">
      {canAct && (
        <form onSubmit={(e) => void create(e)} className="flex gap-2">
          <input className={inputClass} value={name} maxLength={200} placeholder={t('albums.newName')} aria-label={t('albums.newName')} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>{t('albums.create')}</Button>
        </form>)}
      {(error || loadErr) && <p role="alert" className="text-sm text-hud-danger">{errText(t, error ?? loadErr)}</p>}
      {items === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : items.length === 0 ? <p className="text-sm text-hud-muted">{t('albums.empty')}</p> : (
        <table className="w-full text-left text-sm">
          <thead className="text-hud-muted"><tr><th className="py-1">{t('albums.name')}</th><th>{t('albums.assets')}</th><th>{t('albums.owner')}</th><th>{t('albums.shared')}</th>{canAct && <th>{t('actions')}</th>}</tr></thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.id} className="border-t border-hud-border tabular-nums">
                <td className="py-1">{a.name ?? '—'}</td><td>{fmtNum(a.assetCount, i18n.language)}</td><td>{a.owner ?? '—'}</td>
                <td>{a.shared ? t('albums.sharedWith', { count: a.sharedWith }) : t('no')}</td>
                {canAct && <td><Button disabled={busy} onClick={() => setDel(a)}>{t('albums.delete')}</Button></td>}
              </tr>))}
          </tbody>
        </table>)}
      {del && <ConfirmDialog title={t('albums.deleteTitle')} warning={t('albums.deleteWarning', { name: del.name ?? '' })} confirmLabel={t('albums.delete')} busy={busy} onCancel={() => setDel(null)} onConfirm={() => void remove()} />}
    </div>
  );
}
