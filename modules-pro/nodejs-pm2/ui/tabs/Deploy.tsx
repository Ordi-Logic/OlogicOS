import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, apiUpload, Button, inputClass } from '@ologicos/sdk';
import { appBase, errCode, errText, useOperation, type App } from '../api';
import OpOutput from '../OpOutput';

const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export default function Deploy({ instanceId, app, canAct, onChanged }: { instanceId: string; app: App | null; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const [name, setName] = useState(app?.name ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { op, start, running } = useOperation(instanceId, onChanged);
  const busy = running || pct !== null;

  const send = async () => {
    if (!file) return;
    setErr(null); setPct(0);
    try {
      const r = await apiUpload<{ operationId: string }>(`${appBase(instanceId, name)}/deploy`, file, { onProgress: (s, total) => setPct(Math.round((s / total) * 100)) });
      start(r.operationId);
    } catch (e) { setErr(errCode(e)); }
    setPct(null);
  };
  const rollback = async (release: string) => {
    if (!app || !window.confirm(t('deploy.confirmRollback', { release }))) return;
    setErr(null);
    try { start((await apiFetch<{ operationId: string }>(`${appBase(instanceId, app.name)}/rollback`, { method: 'POST', json: { release } })).operationId); }
    catch (e) { setErr(errCode(e)); }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-hud-muted">{t('deploy.hint')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('deploy.name')}</span>
          <input className={inputClass} value={name} disabled={!!app || busy} data-testid="pm-deploy-name" onChange={(e) => setName(e.target.value)} />
          {name && !NAME.test(name) && <span className="text-xs text-hud-danger">{t('errors.invalid_app')}</span>}</label>
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('deploy.file')}</span>
          <input type="file" accept=".zip,application/zip" className="text-sm" data-testid="pm-deploy-file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        <Button variant="primary" data-testid="pm-deploy-send" disabled={!canAct || busy || !file || !NAME.test(name)} onClick={() => void send()}>{pct !== null ? t('deploy.uploading', { pct }) : t('deploy.send')}</Button>
      </div>
      {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err)}</p>}
      <OpOutput op={op} />
      {app && app.releases.length > 0 && (
        <div>
          <h3 className="hud-label">{t('deploy.releases')}</h3>
          <ul className="flex flex-col gap-1 text-sm">{app.releases.map((r) => (
            <li key={r} className="flex items-center gap-2"><span className="font-mono">{r}</span>
              {r === app.current ? <span className="text-xs text-hud-ok">{t('deploy.current')}</span> : <Button className="px-2 py-0.5 text-xs" disabled={!canAct || busy} onClick={() => void rollback(r)}>{t('deploy.rollback')}</Button>}</li>))}</ul>
        </div>)}
    </div>
  );
}
