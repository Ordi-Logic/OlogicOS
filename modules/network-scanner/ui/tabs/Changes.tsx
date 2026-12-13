import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, inputClass, useModuleEvents } from '@ologicos/sdk';
import { base, MODULE, type Change } from '../useScanner';

const TYPES = ['host-discovered', 'host-offline', 'host-recovered', 'port-opened', 'port-closed', 'service-changed'];
const tone: Record<string, string> = { 'host-discovered': 'text-hud-warn', 'port-opened': 'text-hud-warn', 'host-offline': 'text-hud-danger', 'port-closed': 'text-hud-muted', 'host-recovered': 'text-hud-ok', 'service-changed': 'text-hud-warn' };

export default function Changes({ ids, rangeNames }: { ids: string[]; rangeNames: Record<string, string> }) {
  const { t, i18n } = useTranslation('mod:network-scanner');
  const [rows, setRows] = useState<Change[]>([]);
  const [type, setType] = useState('');
  const [tick, setTick] = useState(0);
  const key = ids.join(',');
  useEffect(() => {
    let live = true;
    Promise.allSettled(ids.map((id) => apiFetch<{ changes: Change[] }>(`${base(id)}/changes?limit=200`).then((r) => r.changes.map((c) => ({ ...c, instanceId: id })))))
      .then((res) => { if (live) setRows(res.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).sort((a, b) => b.at.localeCompare(a.at))); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  useModuleEvents(MODULE, ids.length === 1 ? ids[0] : undefined, (e) => { if (e.type === 'network-scanner.scan-complete') setTick((n) => n + 1); });
  const shown = useMemo(() => (type ? rows.filter((r) => r.type === type) : rows), [rows, type]);
  const multi = Object.keys(rangeNames).length > 1;
  return (
    <div className="flex flex-col gap-3">
      <label className="flex w-60 flex-col gap-1 text-sm"><span className="hud-label">{t('changes.type')}</span>
        <select className={inputClass} value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">{t('changes.all')}</option>
          {TYPES.map((k) => <option key={k} value={k}>{t(`changes.${k}`)}</option>)}
        </select></label>
      {shown.length === 0 ? <p className="text-sm text-hud-muted">{t('changes.none')}</p> : (
        <ol className="flex flex-col gap-1" data-testid="changes">
          {shown.map((c, i) => (
            <li key={`${c.at}-${c.ip}-${c.type}-${i}`} className="flex flex-wrap items-baseline gap-3 border-t border-hud-border/50 py-1 text-sm first:border-0" data-testid="change-row">
              <time className="text-xs tabular-nums text-hud-muted" dateTime={c.at}>{new Date(c.at).toLocaleString(i18n.language)}</time>
              <span className={tone[c.type] ?? ''}>{t(`changes.${c.type}`, { defaultValue: c.type })}</span>
              <span className="tabular-nums">{c.ip}{c.port ? `:${c.port}` : ''}</span>
              {multi && c.instanceId && <span className="text-xs text-hud-muted">{rangeNames[c.instanceId]}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
