import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { API, errText, post, useAction, type InstallResult, type UpdatesState } from '../useWindows';

const SEVERITY: Record<string, string> = { Critical: 'text-hud-danger', Important: 'text-hud-warn' };
const catalogUrl = (kb: string) => `https://www.catalog.update.microsoft.com/Search.aspx?q=KB${encodeURIComponent(kb)}`;

export default function Updates({ instanceId, name, data, reload, canAct, isAdmin }: {
  instanceId: string; name: string; data: UpdatesState | null; reload: () => Promise<void>; canAct: boolean; isAdmin: boolean;
}) {
  const { t, i18n } = useTranslation('mod:windows');
  const scan = useAction();
  const install = useAction();
  const [confirm, setConfirm] = useState(false);
  const [autoReboot, setAutoReboot] = useState(false);
  const cancel = useCallback(() => setConfirm(false), []);

  const kind = data?.running?.kind ?? (install.busy ? 'install' : scan.busy ? 'scan' : null);
  const run = (action: typeof scan, path: string, json?: unknown) => void action.run(() => post(`${API}/${instanceId}/updates/${path}`, json)).finally(() => void reload());
  const doInstall = () => { setConfirm(false); run(install, 'install', { autoReboot }); };

  const last = data?.lastInstall ?? null;
  // Le résultat se lit dans `resultCode` : `installed` compte les correctifs tentés.
  const resultText = (r: InstallResult) => {
    const head = r.installed === 0 && r.resultCode === 2 ? t('updates.result.none')
      : [2, 3, 4, 5].includes(r.resultCode) ? t(`updates.result.${r.resultCode}`) : t('updates.result.other', { code: r.resultCode });
    return r.rebootRequired ? `${head} ${t('updates.result.reboot')}` : head;
  };
  const failure = install.error ?? scan.error ?? last?.error ?? data?.error ?? null;
  const updates = data?.updates ?? [];
  const th = 'px-2 py-1 text-left text-xs font-normal text-hud-muted';

  return (
    <div className="flex flex-col gap-3" data-testid="win-updates">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-hud-muted" data-testid="win-updates-checked">{data?.checkedAt ? t('updates.lastCheck', { date: new Date(data.checkedAt).toLocaleString(i18n.language) }) : t('updates.never')}</span>
        <Button className="ml-auto" data-testid="win-updates-scan" disabled={!canAct || !!kind} onClick={() => { install.reset(); run(scan, 'scan'); }}>{t('updates.scan')}</Button>
        {isAdmin && <Button variant="primary" data-testid="win-updates-install" disabled={!!kind || updates.length === 0} onClick={() => { setAutoReboot(false); setConfirm(true); }}>{t('updates.install')}</Button>}
      </div>
      {kind && (
        <p role="status" data-testid="win-updates-progress" className="flex items-center gap-2 rounded border border-hud-accent px-3 py-2 text-sm text-hud-primary">
          <span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-hud-accent" />
          {t(kind === 'install' ? 'updates.installing' : kind === 'reboot' ? 'updates.rebooting' : 'updates.scanning')}
        </p>)}
      {!kind && failure && <p role="alert" data-testid="win-updates-error" className="text-sm text-hud-danger">{t('updates.errorBanner', { reason: errText(t, failure) })}</p>}
      {!kind && !failure && last && !last.error && last.resultCode !== undefined && (
        <p role="status" data-testid="win-updates-result" className={`text-sm ${last.resultCode === 2 ? 'text-hud-ok' : 'text-hud-warn'}`}>{resultText(last as InstallResult)}</p>)}
      {data?.stale && !kind && <p className="text-xs text-hud-warn" data-testid="win-updates-stale">{t('updates.stale')}</p>}
      {data?.checkedAt && updates.length === 0 && <p className="text-sm text-hud-muted">{t('updates.empty')}</p>}
      {updates.length > 0 && (
        <div className="overflow-auto"><table className="w-full text-sm">
          <thead><tr><th className={th}>{t('updates.title')}</th><th className={th}>{t('updates.kb')}</th><th className={th}>{t('updates.severity')}</th><th className={`${th} text-right`}>{t('updates.size')}</th><th className={th}>{t('updates.reboot')}</th></tr></thead>
          <tbody>{updates.map((u, i) => (
            <tr key={`${u.title}-${i}`} className="border-t border-hud-border/40" data-testid="win-update-row">
              <td className="px-2 py-1">{u.title}</td>
              <td className="px-2 py-1"><span className="inline-flex flex-wrap gap-1">{u.kb.length ? u.kb.map((kb) => (
                <a key={kb} href={catalogUrl(kb)} target="_blank" rel="noopener noreferrer" aria-label={t('updates.kbLink', { kb })} className="rounded border border-hud-accent px-1.5 py-0.5 text-xs text-hud-primary hover:shadow-hud-glow">KB{kb}</a>)) : '—'}</span></td>
              <td className={`px-2 py-1 text-xs ${SEVERITY[u.severity] ?? 'text-hud-muted'}`}>{t(`updates.sev.${u.severity}`, { defaultValue: u.severity })}</td>
              <td className="px-2 py-1 text-right text-xs tabular-nums">{u.sizeMb ?? '—'}</td>
              <td className="px-2 py-1 text-xs">{u.rebootRequired ? t('updates.yes') : t('updates.no')}</td>
            </tr>))}</tbody></table></div>)}
      {confirm && (
        <ConfirmDialog title={t('updates.confirmTitle', { name })} warning={t('updates.confirmWarn')} confirmLabel={t('updates.install')} onCancel={cancel} onConfirm={doInstall}>
          <label className="mb-3 flex items-center gap-2 text-sm">
            <input type="checkbox" data-testid="win-updates-autoreboot" checked={autoReboot} onChange={(e) => setAutoReboot(e.target.checked)} />{t('updates.autoReboot')}
          </label>
        </ConfirmDialog>)}
    </div>
  );
}
