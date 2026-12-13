import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '@ologicos/sdk';
import { base, fmtDate, fmtMoney, fmtPhone, type Call } from '../useVoipms';

const FILTERS = ['all', 'in', 'out', 'missed'] as const;
const num = (s: string) => { const d = s.replace(/\D/g, '').slice(-10); return d.length === 10 ? fmtPhone(d) : s; };

export default function Calls({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:voip-ms');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [calls, setCalls] = useState<Call[]>([]);
  const [error, setError] = useState(false);
  const load = useCallback(async () => {
    try { setCalls((await apiFetch<{ calls: Call[] }>(`${base(instanceId)}/calls?filter=${filter}`)).calls); setError(false); } catch { setError(true); }
  }, [instanceId, filter]);
  useEffect(() => { void load(); }, [load]);
  return (
    <div data-testid="voipms-calls">
      <div role="group" aria-label={t('calls.filter')} className="mb-2 flex gap-1">
        {FILTERS.map((f) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}
            className={`rounded border px-2 py-0.5 text-xs ${filter === f ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted'}`}>{t(`calls.filters.${f}`)}</button>
        ))}
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      {!error && calls.length === 0 ? <p className="text-sm text-hud-muted">{t('calls.empty')}</p> : (
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-hud-muted"><tr><th className="py-1">{t('calls.date')}</th><th>{t('calls.direction')}</th><th>{t('calls.from')}</th><th>{t('calls.to')}</th><th>{t('calls.duration')}</th><th>{t('calls.cost')}</th><th>{t('calls.status')}</th></tr></thead>
          <tbody>
            {calls.map((c) => {
              const missed = c.direction === 'in' && !c.answered;
              return (
                <tr key={c.uniqueid} className="border-t border-hud-border/50" data-testid="voipms-call-row">
                  <td className="py-1 tabular-nums">{fmtDate(c.date, i18n.language)}</td>
                  <td className={missed ? 'text-hud-danger' : ''}>{t(c.direction === 'in' ? (missed ? 'calls.missed' : 'calls.in') : 'calls.out')}</td>
                  <td>{num(c.callerid)}</td><td>{num(c.destination)}</td>
                  <td className="tabular-nums">{c.duration || `${c.seconds}s`}</td><td className="tabular-nums">{fmtMoney(c.cost, i18n.language)}</td>
                  <td className={c.answered ? 'text-hud-ok' : c.disposition === 'FAILED' ? 'text-hud-danger' : 'text-hud-warn'}>{t(`calls.dispo.${c.disposition.replace(' ', '_')}`, { defaultValue: c.disposition })}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
