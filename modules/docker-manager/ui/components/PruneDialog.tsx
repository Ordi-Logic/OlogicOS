import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errText, fmtBytes, base, post, useAction } from '../useDocker';
import ConfirmDialog from './ConfirmDialog';

interface Estimate { count: number; reclaimableBytes: number; approximate: boolean; items: { id: string; tags?: string[]; size?: number }[] }

/** Nettoyage des images : estimation (dry-run) → confirmation explicite → exécution. */
export default function PruneDialog({ instanceId, onClose, onDone }: { instanceId: string; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const [all, setAll] = useState(false);
  const [est, setEst] = useState<Estimate | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const act = useAction();

  useEffect(() => {
    let off = false; setEst(null); setLoadErr(null);
    post<Estimate>(`${base(instanceId)}/prune/images`, { dryRun: true, all })
      .then((r) => { if (!off) setEst(r); }).catch((e: { message?: string }) => { if (!off) setLoadErr(e.message ?? 'error'); });
    return () => { off = true; };
  }, [instanceId, all]);

  const go = () => void act.run(() => post(`${base(instanceId)}/prune/images`, { dryRun: false, confirm: true, all }), { success: true }).then((r) => { if (r) { onDone(); onClose(); } });
  return (
    <ConfirmDialog title={t('prune.title')} warning={t('prune.warning')} confirmLabel={t('prune.confirm')} busy={act.busy} disabled={!est || est.count === 0}
      error={loadErr || act.error ? errText(t, loadErr ?? act.error) : undefined} onCancel={onClose} onConfirm={go}>
      <label className="mb-2 flex items-center gap-2 text-sm"><input type="checkbox" data-testid="dm-prune-all" checked={all} onChange={(e) => setAll(e.target.checked)} />{t('prune.all')}</label>
      <p className="mb-3 text-sm" data-testid="dm-prune-estimate" role="status">
        {!est ? t('loading') : est.count === 0 ? t('prune.nothing') : t(est.approximate ? 'prune.estimateApprox' : 'prune.estimate', { count: est.count, size: fmtBytes(est.reclaimableBytes) })}
      </p>
      {act.busy && <p className="mb-3 text-sm text-hud-muted" role="status">{t('prune.running')}</p>}
    </ConfirmDialog>
  );
}
