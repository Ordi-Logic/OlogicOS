import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, InstancePicker, inputClass, useAuthRole, useIsPocket, useModules, useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import { FailureView } from './FailureView';
import { AiTriageCard, IdentityHeader, ImpactCard, MetricsCard, RawErrorCard, SuggestedActions } from './Forensics';
import MaintenanceTab from './MaintenanceTab';
import PoliciesTab from './PoliciesTab';
import StatsTab from './StatsTab';
import { B, humanDuration, post, sevDot, titleOf, toFailure, useLoad, type Failure, type Incident, type ObservedAlert, type Severity, type Summary } from './api';

type Tab = 'incidents' | 'maintenance' | 'policies' | 'stats';
type StatusFilter = '' | 'open' | 'acknowledged' | 'correlated';

function Detail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:incident-center');
  const canAct = useAuthRole(['admin', 'operator']);
  const { data: inc, reload } = useLoad<Incident>(`${B}/incidents/${id}`);
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState<Failure | null>(null);
  if (!inc) return null;
  const live = inc.status !== 'resolved';
  const act = async (path: string, body?: unknown) => { setFailure(null); try { await post(`/incidents/${id}/${path}`, body); setNote(''); await reload(); onChanged(); } catch (e) { setFailure(toFailure(e)); } };
  const when = (d: string) => new Date(d).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'medium' });
  return (
    <HudPanel title={titleOf(inc, i18n.language)} className="min-w-0">
      <div className="flex flex-col gap-3 p-3 text-sm" data-testid="incident-detail">
        <IdentityHeader inc={inc} />
        {failure && <FailureView f={failure} />}
        {canAct && live && (
          <div className="flex flex-wrap items-center gap-2">
            {inc.status !== 'acknowledged' && <Button variant="primary" onClick={() => void act('ack', { note })}>{t('actions.ack')}</Button>}
            {[60, 240, 1440].map((m) => <Button key={m} onClick={() => void act('snooze', { minutes: m })}>{t(`actions.snooze${m}`)}</Button>)}
            <Button onClick={() => void act('resolve', { note })}>{t('actions.resolve')}</Button>
          </div>
        )}
        {canAct && live && (
          <div className="flex gap-2">
            <input className={inputClass} value={note} maxLength={500} placeholder={t('detail.notePlaceholder')} aria-label={t('detail.notePlaceholder')} onChange={(e) => setNote(e.target.value)} />
            <Button disabled={!note.trim()} onClick={() => void act('note', { note })}>{t('actions.addNote')}</Button>
          </div>
        )}
        {inc.diagnostics && (
          <>
            <MetricsCard d={inc.diagnostics} />
            <RawErrorCard d={inc.diagnostics} />
            <ImpactCard d={inc.diagnostics} />
            <AiTriageCard inc={inc} canAct={canAct && live} onRetry={() => void act('triage')} />
            <SuggestedActions d={inc.diagnostics} />
          </>
        )}
        {(inc.children?.length ?? 0) > 0 && (
          <section>
            <h3 className="hud-label">{t('detail.children')}</h3>
            <ul className="mt-1 list-disc pl-5">{inc.children!.map((c) => <li key={c.id}>{titleOf(c, i18n.language)}</li>)}</ul>
          </section>
        )}
        <section>
          <h3 className="hud-label">{t('detail.timeline')}</h3>
          <ol className="mt-1 flex flex-col gap-1">
            {(inc.timeline ?? []).slice().reverse().map((e, k) => (
              <li key={`${e.at}-${k}`} className="border-l-2 border-hud-border pl-2" data-testid="timeline-entry">
                <span className="tabular-nums text-hud-muted">{when(e.at)}</span> — {t(`timeline.${e.type}`, { defaultValue: e.type, n: e.count as number | undefined })}
                {e.by && e.by !== 'system' ? ` (${e.by})` : ''}{e.note ? ` : ${e.note}` : ''}
                {e.type === 'occurrence' && e.count ? ` ×${String(e.count)}` : ''}
                {e.type === 'resolved' && e.how ? ` — ${t(`timeline.how.${String(e.how)}`, { defaultValue: String(e.how) })}` : ''}
                {e.type === 'notified' || e.type === 'escalated' ? ` — ${e.channel ? `${t(`policies.${String(e.channel)}`, { defaultValue: String(e.channel) })} → ` : ''}${e.ok ? t('timeline.ok') : `${t('timeline.failed')}${e.code ? ` (${String(e.code)})` : ''}`}` : ''}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </HudPanel>
  );
}

/** Anomalies en observation (anti-battement) : pré-alertes qui ne créent ni incident ni escalade tant que le seuil de confirmation n'est pas atteint. */
function Observing() {
  const { t } = useTranslation('mod:incident-center');
  const { data: rows = [] } = useLoad<ObservedAlert[]>(`${B}/observing`, 5_000);
  if (rows.length === 0) return null;
  return (
    <details className="rounded border border-hud-border bg-hud-surface p-2" data-testid="observing">
      <summary className="cursor-pointer text-sm text-hud-warn">{t('observing.title', { n: rows.length })}</summary>
      <p className="mt-1 text-xs text-hud-muted">{t('observing.hint')}</p>
      <ul className="mt-2 flex flex-col gap-1">
        {rows.map((o) => (
          <li key={o.id} className="flex items-center gap-2 text-xs" data-testid="observing-row">
            <span className="tabular-nums text-hud-warn">{o.streak}/{o.required}</span>
            <span className="min-w-0 flex-1 truncate">{o.eventType}{o.sourceEntityId !== '-' ? ` · ${o.sourceEntityId}` : ''}</span>
            <span className="text-hud-muted">{t('observing.confirmsIn', { n: Math.max(0, Math.ceil((+new Date(o.confirmsAt) - Date.now()) / 1000)) })}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Incidents({ summary, selected, setSelected }: { summary?: Summary; selected: string | null; setSelected: (id: string | null) => void }) {
  const { t, i18n } = useTranslation('mod:incident-center');
  const [severity, setSeverity] = useState<'' | Severity>('');
  const [module, setModule] = useState('');
  const [status, setStatus] = useState<StatusFilter>('');
  const pocket = useIsPocket();
  const query = useMemo(() => {
    const q = new URLSearchParams();
    if (severity) q.set('severity', severity);
    if (module) q.set('module', module);
    if (status === 'open' || status === 'acknowledged') q.set('status', status);
    if (status === 'correlated') q.set('correlated', 'true');
    return q.toString();
  }, [severity, module, status]);
  const { data: list = [], reload, error } = useLoad<Incident[]>(`${B}/incidents${query ? `?${query}` : ''}`);
  const { data: all = [] } = useLoad<Incident[]>(`${B}/incidents`, 0);
  const modules = [...new Set(all.map((i) => i.sourceModule))].sort();
  void summary;
  // Vue mobile : le détail remplace la liste (sinon il s'affiche sous elle, hors de l'écran).
  if (pocket && selected) {
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <Button onClick={() => setSelected(null)}>{t('incidents.back')}</Button>
        <Detail key={selected} id={selected} onChanged={() => void reload()} />
      </div>
    );
  }
  return (
    <div className="grid gap-3 lg:h-full lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-2 lg:min-h-0">
        <Observing />
        <div className="flex flex-wrap gap-2">
          <select className={`${inputClass} !w-auto`} aria-label={t('filters.severity')} value={severity} onChange={(e) => setSeverity(e.target.value as '' | Severity)}>
            <option value="">{t('filters.allSeverities')}</option>
            {(['critical', 'warning', 'info'] as const).map((s) => <option key={s} value={s}>{t(`severity.${s}`)}</option>)}
          </select>
          <select className={`${inputClass} !w-auto`} aria-label={t('filters.module')} value={module} onChange={(e) => setModule(e.target.value)}>
            <option value="">{t('filters.allModules')}</option>
            {modules.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <select className={`${inputClass} !w-auto`} aria-label={t('filters.status')} value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
            <option value="">{t('filters.allStatuses')}</option>
            <option value="open">{t('filters.open')}</option>
            <option value="acknowledged">{t('filters.acknowledged')}</option>
            <option value="correlated">{t('filters.correlated')}</option>
          </select>
        </div>
        {error && <p className="text-sm text-hud-danger">{t('loadError')}</p>}
        {list.length === 0 && !error && <p className="text-sm text-hud-muted">{t('incidents.empty')}</p>}
        <ul className="flex max-h-[40vh] min-h-0 flex-col gap-1 overflow-y-auto lg:max-h-none lg:flex-1" data-testid="incident-list">
          {list.map((i) => (
            <li key={i.id}>
              <button type="button" onClick={() => setSelected(i.id)} data-testid="incident-row" aria-current={selected === i.id}
                className={`flex w-full items-center gap-2 rounded border bg-hud-surface p-2 text-left text-sm ${selected === i.id ? 'border-hud-accent' : 'border-hud-border'}`}>
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${sevDot(i.severity)}`} role="img" aria-label={t(`severity.${i.severity}`)} />
                <span className="min-w-0 flex-1 truncate">{titleOf(i, i18n.language)}</span>
                {i.occurrenceCount > 1 && <span className="tabular-nums text-hud-muted">×{i.occurrenceCount}</span>}
                {i.correlated && <span className="text-xs text-hud-muted">{t('status.correlated')}</span>}
                {(i.childCount ?? 0) > 0 && <span className="text-xs text-hud-warn">{t('incidents.children', { count: i.childCount })}</span>}
                <span className="text-xs text-hud-muted">{t(`status.${i.status}`)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="min-w-0 lg:min-h-0 lg:overflow-y-auto">
        {selected ? <Detail id={selected} onChanged={() => void reload()} /> : <p className="text-sm text-hud-muted">{t('incidents.select')}</p>}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:incident-center');
  const canAct = useAuthRole(['admin', 'operator']);
  const [tab, setTab] = useState<Tab>('incidents');
  const [quick, setQuick] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  // Clic sur un incident du widget : le `prompt` du handoff porte l'identifiant de l'incident à afficher.
  useWorkspaceHandoff('incident-center', (h) => { if (h.prompt) { setTab('incidents'); setSelected(h.prompt); } });
  const { data: summary, reload } = useLoad<Summary>(`${B}/summary`);
  const mttr = summary?.mttrMs != null ? humanDuration(summary.mttrMs) : null;
  const tabs: Tab[] = ['incidents', 'maintenance', 'policies', 'stats'];
  void initialInstanceId;
  return (
    <div className="flex h-full flex-col gap-3 bg-hud-surface p-3 text-hud-primary">
      <header className="flex flex-wrap items-center gap-4">
        <h1 className="hud-label !text-hud-primary">{t('title')}</h1>
        <dl className="flex flex-1 flex-wrap gap-4 text-sm">
          <div><dt className="text-hud-muted">{t('header.mttr')}</dt><dd className="tabular-nums" data-testid="mttr">{mttr ? `${mttr.value} ${t(`unit.${mttr.unit}`)}` : '—'}</dd></div>
          <div><dt className="text-hud-muted">{t('header.open')}</dt><dd className="tabular-nums" data-testid="open-count">{summary?.unacknowledged ?? 0}</dd></div>
          <div><dt className="text-hud-muted">{t('header.correlated')}</dt><dd className="tabular-nums">{summary?.correlated ?? 0}</dd></div>
        </dl>
        {canAct && <Button variant="primary" onClick={() => setQuick(true)}>{t('header.quickMaintenance')}</Button>}
      </header>
      <nav role="tablist" className="flex gap-1 border-b border-hud-border">
        {tabs.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted'}`}>{t(`tabs.${k}`)}</button>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-auto" role="tabpanel">
        {tab === 'incidents' && <Incidents summary={summary} selected={selected} setSelected={setSelected} />}
        {tab === 'maintenance' && <MaintenanceTab />}
        {tab === 'policies' && <PoliciesTab />}
        {tab === 'stats' && <StatsTab />}
      </div>
      {quick && <QuickMaintenance onClose={() => { setQuick(false); void reload(); }} />}
    </div>
  );
}

/** Maintenance immédiate en 1 clic : module (+ instance) et durée. */
function QuickMaintenance({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('mod:incident-center');
  const { data: modules } = useModules();
  const [moduleId, setModuleId] = useState('');
  const [instanceId, setInstanceId] = useState('');
  const [minutes, setMinutes] = useState(60);
  const [failure, setFailure] = useState<Failure | null>(null);
  const go = async () => {
    try { await post('/maintenances/quick', { moduleId, ...(instanceId ? { instanceId } : {}), durationMinutes: minutes }); onClose(); } catch (e) { setFailure(toFailure(e)); }
  };
  return (
    <div role="dialog" aria-label={t('header.quickMaintenance')} className="rounded border border-hud-accent bg-hud-surface p-3 shadow-hud-glow">
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">{t('maintenance.moduleId')}
          <select className={inputClass} value={moduleId} onChange={(e) => { setModuleId(e.target.value); setInstanceId(''); }}>
            <option value="">—</option>
            {(modules ?? []).filter((m) => m.status === 'loaded' && m.id !== 'incident-center').map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
          </select>
        </label>
        {moduleId && (
          <div className="flex flex-col gap-1"><span>{t('maintenance.instance')}</span>
            <InstancePicker moduleId={moduleId} value={instanceId} onChange={(v) => setInstanceId(v ?? '')} allowAll allowCreate={false} />
          </div>
        )}
        <label className="flex flex-col gap-1">{t('maintenance.duration')}
          <select className={inputClass} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            {[30, 60, 120, 240, 1440].map((m) => <option key={m} value={m}>{t('maintenance.minutes', { count: m })}</option>)}
          </select>
        </label>
        <Button variant="primary" disabled={!moduleId} onClick={() => void go()}>{t('maintenance.start')}</Button>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
      </div>
      {failure && <FailureView f={failure} />}
    </div>
  );
}
