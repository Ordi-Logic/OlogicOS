import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import { base, errCode, errText, useOperation } from './api';
import OpOutput from './OpOutput';

interface State { status: 'ready' | 'installing' | 'failed' | 'unreachable'; operationId?: string; code?: string }

/** Prépare la machine à l'ouverture de l'instance et affiche l'avancement ; invisible quand elle est prête. */
export default function Setup({ instanceId, onReady }: { instanceId: string; onReady: () => void }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const [state, setState] = useState<State | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [installed, setInstalled] = useState(false);
  const { op, start } = useOperation(instanceId, () => { setInstalled(true); onReady(); });
  const ensure = useCallback(async (retry: boolean) => {
    setErr(null); setState(null); setInstalled(false);
    try {
      const s = await apiFetch<State>(`${base(instanceId)}/host/ensure`, { method: 'POST', json: { retry } });
      setState(s);
      if (s.operationId) start(s.operationId);
    } catch (e) { setErr(errCode(e)); }
  }, [instanceId, start]);
  useEffect(() => { void ensure(false); }, [ensure]);

  if (state?.status === 'ready' || (installed && op?.status === 'ok')) return null;
  const code = err ?? (op?.status === 'failed' ? op.code : state?.code);
  const failed = !!code || state?.status === 'failed';
  return (
    <div className="flex flex-col gap-2 rounded border border-hud-border p-3" data-testid="pm-setup">
      <p role={failed ? 'alert' : 'status'} className={`text-sm ${failed ? 'text-hud-danger' : 'text-hud-primary'}`}>
        {t(failed ? `setup.${state?.status === 'unreachable' ? 'unreachable' : 'failed'}` : state ? 'setup.installing' : 'setup.checking')}
        {code ? ` · ${errText(t, code)}` : ''}
      </p>
      <OpOutput op={op} />
      {failed && <div><Button variant="primary" onClick={() => void ensure(true)}>{t('setup.retry')}</Button></div>}
    </div>
  );
}
