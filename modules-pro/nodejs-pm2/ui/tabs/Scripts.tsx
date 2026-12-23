import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import { appBase, errCode, errText, useOperation, type App } from '../api';
import OpOutput from '../OpOutput';

export default function Scripts({ instanceId, app, canAct }: { instanceId: string; app: App; canAct: boolean }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const [err, setErr] = useState<string | null>(null);
  const { op, start, running } = useOperation(instanceId);
  const launch = async (script: string) => {
    setErr(null);
    try { start((await apiFetch<{ operationId: string }>(`${appBase(instanceId, app.name)}/script`, { method: 'POST', json: { script } })).operationId); }
    catch (e) { setErr(errCode(e)); }
  };
  return (
    <div className="flex flex-col gap-2">
      {!app.scripts.length && <p className="text-sm text-hud-muted">{t('scripts.none')}</p>}
      <ul className="flex flex-col gap-1">{app.scripts.map((s) => (
        <li key={s.name} className="flex items-center gap-2 text-sm">
          <Button className="px-2 py-0.5 text-xs" disabled={!canAct || running} onClick={() => void launch(s.name)}>{t('scripts.run')}</Button>
          <span className="font-medium">{s.name}</span><span className="truncate font-mono text-xs text-hud-muted">{s.command}</span>
        </li>))}</ul>
      {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err)}</p>}
      <OpOutput op={op} />
    </div>
  );
}
