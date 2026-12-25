import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icon, inputClass, useIsPocket } from '@ologicos/sdk';
import { api, type Approval, type GrantScope } from '../api';

/** Carte d'approbation critique : l'action est suspendue côté serveur tant que l'administrateur n'a pas tranché. */
export function ApprovalCard({ approval }: { approval: Approval }) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const pocket = useIsPocket();
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const fields = approval.secretFields ?? [];
  const missing = !approval.secretsCached && fields.some((f) => !secrets[f]);
  const [left, setLeft] = useState(() => Math.max(0, Math.round((Date.parse(approval.expiresAt) - Date.now()) / 1000)));
  useEffect(() => {
    const id = setInterval(() => setLeft(Math.max(0, Math.round((Date.parse(approval.expiresAt) - Date.now()) / 1000))), 1000);
    return () => clearInterval(id);
  }, [approval.expiresAt]);

  const decide = async (verb: 'approve' | 'reject', grant?: GrantScope) => {
    setBusy(verb); setErr(null);
    try { await api.decide(approval.approvalId, verb, verb === 'approve' && fields.length ? secrets : undefined, grant); } catch { setErr(t('approval.failed')); setBusy(null); }
  };
  // Les identifiants d'instance sont remplacés par leur nom à l'affichage ; l'action exécutée reste celle conservée par le serveur.
  const names = new Map(Object.entries(approval.instanceNames ?? {}));
  const shownArgs = JSON.stringify(approval.args, (_, v: unknown) => (typeof v === 'string' ? names.get(v) ?? v : v), 2);
  const tone = approval.destructive ? 'border-hud-danger text-hud-danger' : 'border-hud-warn text-hud-warn';
  return (
    <div role="alertdialog" aria-label={t('approval.title')} data-testid="approval-card" className={`my-2 rounded-md border-2 bg-hud-surface-strong p-3 shadow-hud-glow ${tone}`}>
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold"><Icon name="alert" size={16} />{t('approval.title')}
        <span className="ml-auto text-xs font-normal text-hud-muted">{left > 3600 ? t('approval.expiresInHours', { hours: Math.round(left / 3600) }) : t('approval.expiresIn', { sec: left })}</span></div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-hud-text">
        <dt className="text-hud-muted">{t('approval.action')}</dt><dd className="font-mono">{approval.name}{approval.destructive ? ` — ${t('approval.destructive')}` : ''}</dd>
        <dt className="text-hud-muted">{t('approval.instance')}</dt><dd>{approval.instanceName ?? approval.instanceId ?? '—'}</dd>
        <dt className="text-hud-muted">{t('approval.module')}</dt><dd>{approval.moduleId ?? '—'}</dd>
      </dl>
      <pre className="mt-2 max-h-32 overflow-auto rounded border border-hud-border bg-hud-bg/60 p-2 text-xs text-hud-text">{shownArgs}</pre>
      {fields.map((f) => (
        <label key={f} className="mt-2 flex flex-col gap-1 text-xs text-hud-text">
          <span className="text-hud-muted">{t(`approval.secret.${f}`, { defaultValue: f })}</span>
          <input type="password" autoComplete="off" className={inputClass} value={secrets[f] ?? ''} disabled={busy !== null}
            placeholder={approval.secretsCached ? t('approval.secretCached') : ''} onChange={(e) => setSecrets((s) => ({ ...s, [f]: e.target.value }))} />
        </label>
      ))}
      {fields.length > 0 && <p className="mt-1 text-xs text-hud-muted">{t('approval.secretHint')}</p>}
      {err && <p role="alert" className="mt-1 text-xs text-hud-danger">{err}</p>}
      <div className={`mt-3 flex gap-2 ${pocket ? '[&>button]:min-h-12 [&>button]:flex-1' : 'justify-end'}`}>
        <Button disabled={busy !== null} onClick={() => void decide('reject')}>{t('approval.reject')}</Button>
        <Button variant="danger" disabled={busy !== null || missing} onClick={() => void decide('approve')}>{t('approval.approve')}</Button>
      </div>
      {approval.grantable && (
        <div className="mt-2 border-t border-hud-border pt-2">
          <p className="mb-1.5 text-xs text-hud-muted">{t('approval.grant.title')}</p>
          <div className={`flex flex-wrap gap-2 ${pocket ? '[&>button]:min-h-12 [&>button]:flex-1' : 'justify-end'}`}>
            {approval.instanceId ? (
              <>
                <Button disabled={busy !== null} onClick={() => void decide('approve', 'instance')}>{t('approval.grant.instance')}</Button>
                <Button disabled={busy !== null} onClick={() => void decide('approve', 'all')}>{t('approval.grant.all')}</Button>
              </>
            ) : (
              <Button disabled={busy !== null} onClick={() => void decide('approve', 'all')}>{t('approval.grant.tool')}</Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
