import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { B, humanDuration, titleOf, useLoad, type Incident, type Stats } from './api';

/** Archives des incidents résolus, modules les plus bruyants, temps moyen de résolution. */
export default function StatsTab() {
  const { t, i18n } = useTranslation('mod:incident-center');
  const [days, setDays] = useState<7 | 30 | 90>(7);
  const { data: stats } = useLoad<Stats>(`${B}/stats?days=${days}`, 30_000);
  const { data: history = [] } = useLoad<Incident[]>(`${B}/history?days=${days}&limit=100`, 30_000);
  const mttr = stats?.mttrMs != null ? humanDuration(stats.mttrMs) : null;
  const when = (d: string | null) => (d ? new Date(d).toLocaleString(i18n.language) : '—');
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div role="group" aria-label={t('stats.period')} className="flex gap-1">
        {([7, 30, 90] as const).map((d) => (
          <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}
            className={`rounded border px-3 py-1 ${days === d ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted'}`}>{t('stats.days', { count: d })}</button>
        ))}
      </div>
      <dl className="flex flex-wrap gap-6">
        <div><dt className="text-hud-muted">{t('stats.total')}</dt><dd className="tabular-nums">{stats?.total ?? 0}</dd></div>
        <div><dt className="text-hud-muted">{t('stats.resolved')}</dt><dd className="tabular-nums">{stats?.resolved ?? 0}</dd></div>
        <div><dt className="text-hud-muted">{t('header.mttr')}</dt><dd className="tabular-nums">{mttr ? `${mttr.value} ${t(`unit.${mttr.unit}`)}` : '—'}</dd></div>
        <div><dt className="text-hud-muted">{t('severity.critical')}</dt><dd className="tabular-nums text-hud-danger">{stats?.bySeverity.critical ?? 0}</dd></div>
        <div><dt className="text-hud-muted">{t('severity.warning')}</dt><dd className="tabular-nums text-hud-warn">{stats?.bySeverity.warning ?? 0}</dd></div>
      </dl>
      <div className="grid gap-4 md:grid-cols-2">
        <section>
          <h3 className="hud-label">{t('stats.topSources')}</h3>
          <ul className="mt-1">{(stats?.topSources ?? []).map((s) => <li key={s.sourceModule} className="flex justify-between"><span>{s.sourceModule}</span><span className="tabular-nums">{s.count}</span></li>)}</ul>
        </section>
        <section>
          <h3 className="hud-label">{t('stats.noisy')}</h3>
          <ul className="mt-1">{(stats?.noisy ?? []).map((n) => <li key={n.fingerprint} className="flex justify-between gap-2"><span className="truncate">{titleOf(n, i18n.language)}</span><span className="tabular-nums">×{n.occurrences}</span></li>)}</ul>
        </section>
      </div>
      <section>
        <h3 className="hud-label">{t('stats.archive')}</h3>
        {history.length === 0 && <p className="text-hud-muted">{t('stats.emptyArchive')}</p>}
        <ul className="mt-1 flex flex-col gap-1">
          {history.map((i) => (
            <li key={i.id} className="flex flex-wrap gap-2 rounded border border-hud-border p-2" data-testid="history-row">
              <span className="flex-1 truncate">{titleOf(i, i18n.language)}</span>
              <span className="text-hud-muted">{t(`severity.${i.severity}`)}</span>
              <span className="text-hud-muted">{when(i.resolvedAt)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
