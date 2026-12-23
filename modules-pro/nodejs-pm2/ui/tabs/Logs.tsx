import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import { base, errCode, errText } from '../api';

export default function Logs({ instanceId, name }: { instanceId: string; name: string }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const [logs, setLogs] = useState<{ out: string[]; err: string[] } | null>(null);
  const [follow, setFollow] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setLogs(await apiFetch(`${base(instanceId)}/logs?name=${encodeURIComponent(name)}&lines=300`)); setError(null); }
    catch (e) { setError(errCode(e)); }
  }, [instanceId, name]);
  useEffect(() => {
    void load();
    if (!follow) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [load, follow]);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />{t('logs.follow')}</label>
        <Button className="px-2 py-0.5 text-xs" onClick={() => void load()}>{t('logs.refresh')}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {(['out', 'err'] as const).map((k) => (
        <div key={k}><h3 className="hud-label">{t(`logs.${k}`)}</h3>
          <pre className={`max-h-64 overflow-auto whitespace-pre-wrap rounded border border-hud-border p-2 font-mono text-xs ${k === 'err' ? 'text-hud-warn' : ''}`}>{logs?.[k].join('\n') || t('logs.empty')}</pre></div>))}
    </div>
  );
}
