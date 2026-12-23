import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import { base, errCode, errText, useOperation } from '../api';
import OpOutput from '../OpOutput';

export default function Host({ instanceId, onChanged }: { instanceId: string; onChanged: () => void }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const [host, setHost] = useState<Record<string, string | boolean | null> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const detect = useCallback(async () => {
    try { setHost(await apiFetch(`${base(instanceId)}/host`)); setErr(null); }
    catch (e) { setErr(errCode(e)); }
  }, [instanceId]);
  useEffect(() => { void detect(); }, [detect]);
  const { op, start, running } = useOperation(instanceId, () => { void detect(); onChanged(); });
  const install = async () => {
    if (!window.confirm(t(host?.runtime === 'docker' ? 'host.confirmDocker' : 'host.confirmNative'))) return;
    setErr(null);
    try { start((await apiFetch<{ operationId: string }>(`${base(instanceId)}/host/install`, { method: 'POST' })).operationId); }
    catch (e) { setErr(errCode(e)); }
  };
  return (
    <div className="flex flex-col gap-3">
      {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err)}</p>}
      {!host ? <p className="text-sm text-hud-muted">{t('loading')}</p> : (
        <>
          <p role="status" className={`text-sm ${host.ready ? 'text-hud-ok' : 'text-hud-warn'}`}>{t(host.ready ? 'host.ready' : 'host.notReady')}</p>
          <dl className="grid max-w-md grid-cols-2 gap-x-4 text-sm">{Object.entries(host).filter(([k]) => k !== 'ready').map(([k, v]) => (
            <div key={k} className="contents"><dt className="text-hud-muted">{t(`host.${k}`)}</dt><dd>{typeof v === 'boolean' ? t(v ? 'yes' : 'no') : v ?? t('host.missing')}</dd></div>))}</dl>
          <div className="flex gap-2">
            <Button variant="primary" disabled={running} onClick={() => void install()}>{t(host.runtime === 'docker' ? 'host.installDocker' : 'host.installNative')}</Button>
            <Button onClick={() => void detect()}>{t('logs.refresh')}</Button>
          </div>
        </>)}
      <OpOutput op={op} />
    </div>
  );
}
