import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { base, errText, post, useAction, useLive } from '../useOpnsense';

/**
 * Barre d'état persistante des onglets HAProxy / Nginx : modifications en attente, test de configuration (sans recharger)
 * et « Appliquer & Recharger » (côté serveur : configtest bloquant avant reconfigure pour HAProxy, statut du démon pour Nginx).
 */
export default function ProxyStatusBar({ instanceId, plugin, canAct, refreshKey, onApplied }: {
  instanceId: string; plugin: 'haproxy' | 'nginx'; canAct: boolean; refreshKey: number; onApplied: () => void;
}) {
  const { t } = useTranslation('mod:opnsense');
  const state = useLive<{ pending: boolean }>(instanceId, `/${plugin}/state`);
  const act = useAction();
  const [test, setTest] = useState<{ valid: boolean; supported?: boolean; message: string } | null>(null);
  const b = `${base(instanceId)}/${plugin}`;
  useEffect(() => { if (refreshKey > 0) { state.reload(); setTest(null); } }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const pending = state.data?.pending === true;
  const failed = act.error === 'CONFIGTEST_FAILED' || act.error === 'NGINX_NOT_RUNNING';
  const out = test && !test.valid ? test.message : failed ? act.details.join('\n') : '';

  return (
    <div className="flex flex-col gap-2 rounded border border-hud-border p-2" data-testid={`opnsense-${plugin}-bar`}>
      <div className="flex flex-wrap items-center gap-3">
        <span className={`rounded border px-2 py-0.5 text-xs ${pending ? 'border-hud-warn text-hud-warn' : 'border-hud-border text-hud-muted'}`} data-testid={`opnsense-${plugin}-pending`}>
          {pending ? t('proxy.pending') : t('proxy.upToDate')}</span>
        {canAct && <>
          <Button disabled={act.busy} onClick={() => void act.run(async () => { setTest(await post<{ valid: boolean; supported?: boolean; message: string }>(`${b}/configtest`)); })}>{t('proxy.configtest')}</Button>
          <Button variant="primary" disabled={act.busy} onClick={() => void act.run(async () => { setTest(null); await post(`${b}/apply`); state.reload(); onApplied(); }, `${plugin}.applied`)}>{plugin === 'haproxy' ? t('haproxy.testAndApply') : t('proxy.applyReload')}</Button>
          <span className="text-xs text-hud-muted">{t(`${plugin}.applyHint`)}</span></>}
      </div>
      {act.error && <p role="alert" className="text-sm text-hud-danger" data-testid={`opnsense-${plugin}-error`}>{act.error === 'CONFIGTEST_FAILED' ? t(`${plugin}.configtestFailed`) : t('actionError', { code: errText(t, act.error) })}</p>}
      {act.done && <p role="status" className="text-sm text-hud-ok">{t(act.done)}</p>}
      {test?.valid && <p role="status" className="text-sm text-hud-ok">{test.supported === false ? t('proxy.configtestUnsupported') : t('proxy.configtestOk')}</p>}
      {test && !test.valid && <p role="alert" className="text-sm text-hud-danger">{t('proxy.configtestInvalid')}</p>}
      {out && <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-hud-border p-2 text-xs" data-testid={`opnsense-${plugin}-output`}>{out}</pre>}
    </div>
  );
}
