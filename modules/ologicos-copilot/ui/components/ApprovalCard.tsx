import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icon, useIsPocket } from '@ologicos/sdk';
import { api, pretty, type Approval } from '../api';

/** Carte d'approbation critique : l'action est suspendue côté serveur tant que l'administrateur n'a pas tranché. */
export function ApprovalCard({ approval }: { approval: Approval }) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const pocket = useIsPocket();
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [left, setLeft] = useState(() => Math.max(0, Math.round((Date.parse(approval.expiresAt) - Date.now()) / 1000)));
  useEffect(() => {
    const id = setInterval(() => setLeft(Math.max(0, Math.round((Date.parse(approval.expiresAt) - Date.now()) / 1000))), 1000);
    return () => clearInterval(id);
  }, [approval.expiresAt]);

  const decide = async (verb: 'approve' | 'reject') => {
    setBusy(verb); setErr(null);
    try { await api.decide(approval.approvalId, verb); } catch { setErr(t('approval.failed')); setBusy(null); }
  };
  const tone = approval.destructive ? 'border-hud-danger text-hud-danger' : 'border-hud-warn text-hud-warn';
  return (
    <div role="alertdialog" aria-label={t('approval.title')} data-testid="approval-card" className={`my-2 rounded-md border-2 bg-hud-surface-strong p-3 shadow-hud-glow ${tone}`}>
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold"><Icon name="alert" size={16} />{t('approval.title')}
        <span className="ml-auto text-xs font-normal text-hud-muted">{t('approval.expiresIn', { sec: left })}</span></div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-hud-text">
        <dt className="text-hud-muted">{t('approval.action')}</dt><dd className="font-mono">{approval.name}{approval.destructive ? ` — ${t('approval.destructive')}` : ''}</dd>
        <dt className="text-hud-muted">{t('approval.instance')}</dt><dd>{approval.instanceName ?? approval.instanceId ?? '—'}</dd>
        <dt className="text-hud-muted">{t('approval.module')}</dt><dd>{approval.moduleId ?? '—'}</dd>
      </dl>
      <pre className="mt-2 max-h-32 overflow-auto rounded border border-hud-border bg-hud-bg/60 p-2 text-xs text-hud-text">{pretty(approval.args)}</pre>
      {err && <p role="alert" className="mt-1 text-xs text-hud-danger">{err}</p>}
      <div className={`mt-3 flex gap-2 ${pocket ? '[&>button]:min-h-12 [&>button]:flex-1' : 'justify-end'}`}>
        <Button disabled={busy !== null} onClick={() => void decide('reject')}>{t('approval.reject')}</Button>
        <Button variant="danger" disabled={busy !== null} onClick={() => void decide('approve')}>{t('approval.approve')}</Button>
      </div>
    </div>
  );
}
