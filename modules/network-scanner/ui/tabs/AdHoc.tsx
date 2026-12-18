import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass, useInstances } from '@ologicos/sdk';
import PortBadge from '../components/PortBadge';
import { errCode, MODULE, post, type Port } from '../useScanner';

interface Result { ip: string; alive: boolean; latencyMs?: number; hostname?: string | null; macAddress?: string | null; vendor?: string | null; openPorts: Port[] }

export default function AdHoc({ canAct }: { canAct: boolean }) {
  const { t } = useTranslation('mod:network-scanner');
  const [host, setHost] = useState('');
  const [ports, setPorts] = useState('22,80,443,8006');
  const [from, setFrom] = useState(''); // instance (sur un satellite) dont le site exécute le scan ; vide = console maître
  const { data: instances = [] } = useInstances(MODULE);
  const sites = instances.filter((i) => i.enabled && i.satelliteId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null); setRes(null);
    try { setRes(await post<Result>(`/api/modules/${MODULE}/adhoc`, { host: host.trim(), ports: ports.trim(), ...(from ? { instanceId: from } : {}) })); } catch (x) { setError(errCode(x)); } finally { setBusy(false); }
  };
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <p className="text-sm text-hud-muted">{t('adhoc.hint')}</p>
      <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('adhoc.target')}</span><input className={inputClass} value={host} onChange={(e) => setHost(e.target.value)} maxLength={253} required /></label>
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('adhoc.ports')}</span><input className={inputClass} value={ports} onChange={(e) => setPorts(e.target.value)} required /></label>
        {sites.length > 0 && (
          <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('adhoc.from')}</span>
            <select className={inputClass} value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">{t('adhoc.fromMaster')}</option>
              {sites.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select></label>)}
        <Button type="submit" variant="primary" disabled={!canAct || busy || !host.trim()}>{busy ? t('adhoc.running') : t('adhoc.run')}</Button>
      </form>
      {error && <p role="alert" className="text-sm text-hud-danger">{t(`errors.${error}`, { defaultValue: t('errors.error') })}</p>}
      {res && (
        <div className="rounded border border-hud-border p-3" data-testid="adhoc-result">
          {!res.alive ? <p className="text-sm text-hud-muted">{t('adhoc.down', { ip: res.ip })}</p> : (
            <>
              <h4 className="mb-1 text-sm text-hud-primary">{t('adhoc.result', { ip: res.ip })}</h4>
              <p className="mb-2 text-xs text-hud-muted">{[res.hostname, res.macAddress && `${res.macAddress}${res.vendor ? ` (${res.vendor})` : ''}`, res.latencyMs !== undefined && `${res.latencyMs} ms`].filter(Boolean).join(' · ')}</p>
              <span className="flex flex-wrap gap-1">{res.openPorts.length ? res.openPorts.map((p) => <PortBadge key={p.port} p={p} />) : <span className="text-sm text-hud-muted">{t('host.noPorts')}</span>}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
