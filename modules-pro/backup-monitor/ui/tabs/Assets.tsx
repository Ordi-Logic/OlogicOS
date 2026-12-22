import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { actionUrl, errText, fmtBytes, fmtDate, post, useAction, type Asset, type AssetState, type Snapshot } from '../useBackup';
import StatusBadge from '../components/StatusBadge';
import ConfirmDialog from '../components/ConfirmDialog';

const FILTERS: ('all' | AssetState)[] = ['all', 'failed', 'stale', 'warning', 'healthy'];

export default function Assets({ instanceId, snapshot, canAct, providerType, onChanged }: { instanceId: string; snapshot: Snapshot; canAct: boolean; providerType: string; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:backup-monitor');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [q, setQ] = useState('');
  const [confirm, setConfirm] = useState<Asset | null>(null);
  const { run, busy, error } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const rows = snapshot.assets.filter((a) => (filter === 'all' || a.state === filter) && (!q || a.name.toLowerCase().includes(q.toLowerCase())));
  const canVerify = (a: Asset) => providerType === 'pbs' && !!a.store && /^(vm|ct|host)\//.test(a.assetId);

  const verify = async (a: Asset) => {
    const [backupType, backupId] = a.assetId.split('/');
    const r = await run(() => post(actionUrl(instanceId, 'verify'), { store: a.store, backupType, backupId }));
    setConfirm(null);
    if (r) { setDone(a.assetId); onChanged(); }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}
            className={`rounded border px-2 py-0.5 text-xs ${filter === f ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted'}`}>
            {t(`filter.${f}`)}{f !== 'all' ? ` (${snapshot.summary[f]})` : ` (${snapshot.summary.total})`}
          </button>))}
        <input className="ml-auto w-48 rounded border border-hud-border bg-hud-surface px-2 py-0.5 text-sm" placeholder={t('assets.search')} aria-label={t('assets.search')} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{t('actionError', { code: errText(t, error) })}</p>}
      {done && <p role="status" className="text-sm text-hud-ok">{t('assets.verifyStarted', { name: done })}</p>}
      {rows.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
        <table className="w-full text-left text-sm" data-testid="backup-assets">
          <thead className="text-xs text-hud-muted"><tr>
            <th className="py-1">{t('assets.name')}</th><th>{t('assets.status')}</th><th>{t('assets.lastSuccess')}</th><th>{t('assets.points')}</th><th>{t('assets.size')}</th><th>{t('assets.integrity')}</th><th />
          </tr></thead>
          <tbody>
            {rows.map((a) => (
              <tr key={`${a.store ?? ''}/${a.assetId}`} className="border-t border-hud-border/50">
                <td className="py-1.5 pr-2">{a.name}{a.store ? <span className="ml-1 text-xs text-hud-muted">{a.store}</span> : null}</td>
                <td><StatusBadge asset={a} maxH={snapshot.maxBackupAgeHours} /></td>
                <td className="tabular-nums">{fmtDate(a.lastSuccessAt, i18n.language)}{a.rpoAgeH !== null ? <span className="ml-1 text-xs text-hud-muted">({t('assets.age', { hours: a.rpoAgeH })})</span> : null}</td>
                <td className="tabular-nums">{a.restorePoints ?? '—'}</td>
                <td className="tabular-nums">{fmtBytes(a.sizeBytes, t)}</td>
                <td className={a.verifyState === 'ok' ? 'text-hud-ok' : a.verifyState === 'failed' ? 'text-hud-danger' : 'text-hud-muted'}>{t(`verify.${a.verifyState}`)}</td>
                <td className="text-right">{canAct && canVerify(a) && <Button disabled={busy} onClick={() => setConfirm(a)}>{t('assets.verify')}</Button>}</td>
              </tr>))}
          </tbody>
        </table>)}
      {confirm && <ConfirmDialog title={t('assets.verify')} warning={t('assets.verifyWarning', { name: confirm.name })} confirmLabel={t('assets.verify')} busy={busy} onConfirm={() => void verify(confirm)} onCancel={() => setConfirm(null)} />}
    </div>
  );
}
