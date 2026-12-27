import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, inputClass, useAuthRole } from '@ologicos/sdk';
import { errText, fmtBytes, base, useAction } from '../useDocker';
import ConfirmDialog from './ConfirmDialog';

interface Policy {
  mode: 'off' | 'dangling' | 'unused'; intervalHours: number; minAgeDays: number; lastRunAt: string | null; targetChanged: boolean;
  lastResult: { ok: boolean; deleted?: number; reclaimedBytes?: number; code?: string } | null;
}

/** Réglage de l'épuration automatique des images (modifiable par un administrateur). */
export default function AutoPruneDialog({ instanceId, onClose }: { instanceId: string; onClose: () => void }) {
  const { t, i18n } = useTranslation('mod:docker-manager');
  const isAdmin = useAuthRole(['admin']);
  const [p, setP] = useState<Policy | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const act = useAction();
  const url = `${base(instanceId)}/autoprune`;

  useEffect(() => {
    let off = false;
    apiFetch<Policy>(url).then((r) => { if (!off) setP(r); }).catch((e: { message?: string }) => { if (!off) setLoadErr(e.message ?? 'error'); });
    return () => { off = true; };
  }, [url]);

  const valid = !!p && Number.isInteger(p.intervalHours) && p.intervalHours >= 6 && p.intervalHours <= 720 && Number.isInteger(p.minAgeDays) && p.minAgeDays >= 0 && p.minAgeDays <= 365;
  const save = () => p && void act.run(() => apiFetch(url, { method: 'PUT', json: { mode: p.mode, intervalHours: p.intervalHours, minAgeDays: p.minAgeDays } }), { success: true }).then((r) => { if (r) onClose(); });
  const num = (key: 'intervalHours' | 'minAgeDays', min: number, max: number) => (
    <label className="mb-2 flex flex-col gap-1 text-sm"><span className="hud-label">{t(`autoprune.${key}`)}</span>
      <input className={inputClass} type="number" min={min} max={max} disabled={!isAdmin || p?.mode === 'off'} data-testid={`dm-auto-${key}`}
        value={p && Number.isFinite(p[key]) ? p[key] : ''} onChange={(e) => setP((c) => c && { ...c, [key]: e.target.value === '' ? NaN : Number(e.target.value) })} /></label>);

  return (
    <ConfirmDialog title={t('autoprune.title')} warning={p?.mode === 'unused' ? t('autoprune.unusedWarning') : undefined} confirmLabel={t('save')} busy={act.busy} disabled={!isAdmin || !valid}
      error={loadErr || act.error ? errText(t, loadErr ?? act.error) : undefined} onCancel={onClose} onConfirm={save}>
      {!p ? !loadErr && <p className="mb-3 text-sm">{t('loading')}</p> : (
        <>
          <label className="mb-2 flex flex-col gap-1 text-sm"><span className="hud-label">{t('autoprune.mode')}</span>
            <select className={inputClass} data-testid="dm-auto-mode" disabled={!isAdmin} value={p.mode} onChange={(e) => setP({ ...p, mode: e.target.value as Policy['mode'] })}>
              <option value="off">{t('autoprune.mode_off')}</option><option value="dangling">{t('autoprune.mode_dangling')}</option><option value="unused">{t('autoprune.mode_unused')}</option></select></label>
          {num('intervalHours', 6, 720)}
          {num('minAgeDays', 0, 365)}
          {p.targetChanged && <p className="mb-2 text-sm text-hud-warn">{t('autoprune.targetChanged')}</p>}
          <p className="mb-3 text-sm text-hud-muted" data-testid="dm-auto-last">
            {!p.lastRunAt ? t('autoprune.never') : p.lastResult?.ok
              ? t('autoprune.lastOk', { date: new Date(p.lastRunAt).toLocaleString(i18n.language), count: p.lastResult.deleted, size: fmtBytes(p.lastResult.reclaimedBytes) })
              : p.lastResult ? t('autoprune.lastFail', { date: new Date(p.lastRunAt).toLocaleString(i18n.language), reason: errText(t, p.lastResult.code ?? 'error') })
                : t('autoprune.running')}
          </p>
          {!isAdmin && <p className="mb-2 text-sm text-hud-muted">{t('autoprune.adminOnly')}</p>}
        </>)}
    </ConfirmDialog>
  );
}
