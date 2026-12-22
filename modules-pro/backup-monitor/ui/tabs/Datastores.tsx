import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Meter } from '@ologicos/sdk';
import { actionUrl, errText, fmtBytes, fmtDate, post, useAction, type Snapshot } from '../useBackup';
import ConfirmDialog from '../components/ConfirmDialog';

export default function Datastores({ instanceId, snapshot, canAct, providerType, onChanged }: { instanceId: string; snapshot: Snapshot; canAct: boolean; providerType: string; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:backup-monitor');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  const gc = async (store: string) => {
    const r = await run(() => post(actionUrl(instanceId, 'gc'), { store }));
    setConfirm(null);
    if (r) { setDone(store); onChanged(); }
  };
  if (!snapshot.datastores.length) return <p className="text-sm text-hud-muted">{t('datastores.none')}</p>;
  return (
    <div className="flex flex-col gap-3">
      {error && <p role="alert" className="text-sm text-hud-danger">{t('actionError', { code: errText(t, error) })}</p>}
      {done && <p role="status" className="text-sm text-hud-ok">{t('datastores.gcStarted', { store: done })}</p>}
      <div className="grid gap-3 md:grid-cols-2">
        {snapshot.datastores.map((d) => (
          <section key={d.store} className={`rounded border p-3 ${d.alert ? 'border-hud-warn' : 'border-hud-border'}`} data-testid="backup-datastore">
            <h4 className="mb-2 text-hud-primary">{d.store}</h4>
            <Meter value={d.usedPct} warn={85} label={t('datastores.usage')} display={d.usedPct === null ? '—' : `${d.usedPct.toFixed(1)} %`} />
            <dl className="mt-2 grid grid-cols-2 gap-1 text-xs">
              <dt className="text-hud-muted">{t('datastores.used')}</dt><dd className="tabular-nums">{fmtBytes(d.usedB, t)} / {fmtBytes(d.totalB, t)}</dd>
              <dt className="text-hud-muted">{t('datastores.free')}</dt><dd className="tabular-nums">{fmtBytes(d.availB, t)}</dd>
              <dt className="text-hud-muted">{t('datastores.dedup')}</dt><dd className="tabular-nums">{d.dedupFactor === null ? '—' : `${d.dedupFactor}x`}</dd>
              <dt className="text-hud-muted">{t('datastores.lastGc')}</dt><dd>{fmtDate(d.lastGcAt, i18n.language)}</dd>
            </dl>
            {canAct && providerType === 'pbs' && <div className="mt-2 text-right"><Button disabled={busy} onClick={() => setConfirm(d.store)}>{t('datastores.runGc')}</Button></div>}
          </section>))}
      </div>
      {confirm && <ConfirmDialog title={t('datastores.runGc')} warning={t('datastores.gcWarning', { store: confirm })} confirmLabel={t('datastores.runGc')} busy={busy} onConfirm={() => void gc(confirm)} onCancel={() => setConfirm(null)} />}
    </div>
  );
}
