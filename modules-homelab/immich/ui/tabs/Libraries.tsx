import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, fmtNum, send, useAction, useList, type Library } from '../useImmich';

export default function Libraries({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t, i18n } = useTranslation('mod:immich');
  const { items, error: loadErr, reload } = useList<Library>(instanceId, 'libraries', 'libraries');
  const { run, busy, error } = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  const [del, setDel] = useState<Library | null>(null);
  const scan = async (l: Library) => {
    const r = await run(() => send('POST', `${base(instanceId)}/libraries/${encodeURIComponent(l.id)}/scan`));
    if (r) setNotice(t('libraries.scanStarted', { name: l.name ?? '' }));
  };
  const remove = async () => {
    if (!del) return;
    await run(() => send('DELETE', `${base(instanceId)}/libraries/${encodeURIComponent(del.id)}`));
    setDel(null); void reload();
  };
  return (
    <div className="flex flex-col gap-3">
      {(error || loadErr) && <p role="alert" className="text-sm text-hud-danger">{errText(t, error ?? loadErr)}</p>}
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      {items === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : items.length === 0 ? <p className="text-sm text-hud-muted">{t('libraries.empty')}</p> : (
        <table className="w-full text-left text-sm">
          <thead className="text-hud-muted"><tr><th className="py-1">{t('libraries.name')}</th><th>{t('libraries.assets')}</th><th>{t('libraries.paths')}</th>{canAct && <th>{t('actions')}</th>}</tr></thead>
          <tbody>
            {items.map((l) => (
              <tr key={l.id} className="border-t border-hud-border tabular-nums">
                <td className="py-1">{l.name ?? '—'}</td><td>{fmtNum(l.assetCount, i18n.language)}</td><td>{l.importPaths}</td>
                {canAct && <td className="flex gap-1 py-1"><Button disabled={busy} onClick={() => void scan(l)}>{t('libraries.scan')}</Button><Button disabled={busy} onClick={() => setDel(l)}>{t('libraries.delete')}</Button></td>}
              </tr>))}
          </tbody>
        </table>)}
      {del && <ConfirmDialog title={t('libraries.deleteTitle')} warning={t('libraries.deleteWarning', { name: del.name ?? '' })} confirmLabel={t('libraries.delete')} busy={busy} onCancel={() => setDel(null)} onConfirm={() => void remove()} />}
    </div>
  );
}
