import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass, useAuthRole, type WorkspaceProps } from '@ologicos/sdk';
import Builder from './Builder';
import RunDetail from './RunDetail';
import { B, del, post, statusTone, targetModules, toFailure, useLoad, type Catalog, type Failure, type Rule, type Run } from './api';

type Tab = 'rules' | 'builder' | 'history' | 'blueprints';
interface Blueprint { id: string; category: string; icon: string; needs: string[]; confirmOnEnable: boolean }

function FailureView({ f }: { f: Failure }) {
  const { t } = useTranslation('mod:automation-engine');
  return (
    <div role="alert" className="rounded border border-hud-danger p-2 text-sm text-hud-danger">
      {t(`errors.${f.code}`, { defaultValue: t('errors.generic') })}
      {f.details.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs">{f.details.map((d) => <li key={d}>{d.replace(': ', ' — ')}</li>)}</ul>}
    </div>
  );
}

// ── Onglet 1 : règles ───────────────────────────────────────────────────────────────────────────────
function Rules({ rules, catalog, reload, onEdit, onNew }: { rules: Rule[]; catalog: Catalog; reload: () => Promise<void>; onEdit: (r: Rule) => void; onNew: () => void }) {
  const { t, i18n } = useTranslation('mod:automation-engine');
  const isAdmin = useAuthRole(['admin']);
  const canAct = useAuthRole(['admin', 'operator']);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sim, setSim] = useState<Run | null>(null);
  const [confirmEnable, setConfirmEnable] = useState<Rule | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [hook, setHook] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => { setFailure(null); try { await fn(); await reload(); } catch (e) { setFailure(toFailure(e)); } };
  const toggle = (r: Rule, confirm = false) => act(async () => { await post(`/rules/${r.id}/toggle`, { enabled: !r.enabled, confirm }); setConfirmEnable(null); });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-hud-muted">{t('rules.count', { count: rules.length })}</p>
        {isAdmin && <Button variant="primary" onClick={onNew}>{t('rules.new')}</Button>}
      </div>
      {failure && <FailureView f={failure} />}
      {hook && <div role="status" className="rounded border border-hud-accent p-2 text-sm"><p>{t('rules.tokenOnce')}</p><code className="break-all text-xs" data-testid="hook-path">{`${window.location.origin}${hook}`}</code></div>}
      {rules.length === 0 && <p className="text-sm text-hud-muted">{t('rules.empty')}</p>}
      <ul className="flex flex-col gap-2">
        {rules.map((r) => (
          <li key={r.id} className="rounded border border-hud-border bg-hud-surface p-3" data-testid="rule-row">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" role="switch" aria-checked={r.enabled} aria-label={`${r.name} — ${r.enabled ? t('rules.active') : t('rules.inactive')}`} disabled={!canAct}
                onClick={() => (!r.enabled && r.confirmOnEnable ? setConfirmEnable(r) : void toggle(r))}
                className={`rounded-full border px-3 py-0.5 text-xs ${r.enabled ? 'border-hud-ok text-hud-ok' : 'border-hud-border text-hud-muted'}`}>
                {r.enabled ? t('rules.active') : t('rules.inactive')}
              </button>
              <span className="font-medium text-hud-primary">{r.name}</span>
              <span className="rounded border border-hud-border px-1.5 text-xs text-hud-muted">{t(`category.${r.category}`)}</span>
              {r.trigger.type === 'webhook' && <span className="text-xs text-hud-muted">…{r.trigger.tokenHint}</span>}
            </div>
            {r.description && <p className="mt-1 text-xs text-hud-muted">{r.description}</p>}
            <div className="mt-2 flex flex-wrap items-center gap-1 text-xs">
              <span className="rounded bg-hud-accent/20 px-1.5 text-hud-primary">{t(`trigger.type.${r.trigger.type}`)}{r.trigger.eventType ? ` · ${r.trigger.eventType}` : r.trigger.cron ? ` · ${r.trigger.cron}` : ''}</span>
              <span aria-hidden>→</span>
              {targetModules(r, catalog.tools).map((m) => <span key={m} className="rounded border border-hud-border px-1.5 text-hud-text">{t(`action.type.${m}`, { defaultValue: m })}</span>)}
              <span className="ml-auto tabular-nums text-hud-muted">{t('rules.executions', { count: r.stats?.runs ?? 0 })}{r.stats?.lastStatus && <> · <span className={statusTone(r.stats.lastStatus)}>{t(`status.${r.stats.lastStatus}`, { defaultValue: r.stats.lastStatus })}</span></>}</span>
              {r.nextRunAt && <span className="text-hud-muted">{t('rules.next')} {new Date(r.nextRunAt).toLocaleString(i18n.language)}</span>}
            </div>
            {canAct && (
              <div className="mt-2 flex flex-wrap gap-2">
                <Button variant="primary" disabled={!r.enabled} onClick={() => void act(() => post(`/rules/${r.id}/run`))}>{t('rules.runNow')}</Button>
                <Button onClick={() => void act(async () => setSim(await post<Run>(`/rules/${r.id}/dry-run`)))}>{t('rules.dryRun')}</Button>
                {isAdmin && <Button onClick={() => onEdit(r)}>{t('rules.edit')}</Button>}
                {isAdmin && r.trigger.type === 'webhook' && <Button onClick={() => void act(async () => setHook((await post<{ hookPath: string }>(`/rules/${r.id}/rotate-token`)).hookPath))}>{t('rules.rotateToken')}</Button>}
                {isAdmin && (confirmDel === r.id
                  ? <Button variant="danger" onClick={() => void act(async () => { await del(`/rules/${r.id}`); setConfirmDel(null); })}>{t('rules.confirmDelete')}</Button>
                  : <Button onClick={() => setConfirmDel(r.id)}>{t('rules.delete')}</Button>)}
              </div>
            )}
          </li>
        ))}
      </ul>
      {confirmEnable && (
        <div role="alertdialog" aria-label={t('rules.confirmEnableTitle')} className="rounded border border-hud-danger p-3 text-sm">
          <p className="text-hud-danger">{t('rules.confirmEnable', { name: confirmEnable.name })}</p>
          <div className="mt-2 flex gap-2"><Button variant="danger" onClick={() => void toggle(confirmEnable, true)}>{t('rules.enableAnyway')}</Button><Button onClick={() => setConfirmEnable(null)}>{t('common.cancel')}</Button></div>
        </div>
      )}
      {sim && <HudPanel title={t('rules.simulation')}>{sim.status === 'dry_run' && !sim.steps.length && sim.conditions && !sim.conditions.pass && <p className="mb-2 text-sm text-hud-warn">{t('rules.simNoMatch')}</p>}<RunDetail run={sim} /></HudPanel>}
    </div>
  );
}

// ── Onglet 3 : historique ───────────────────────────────────────────────────────────────────────────
function History({ rules }: { rules: Rule[] }) {
  const { t } = useTranslation('mod:automation-engine');
  const [status, setStatus] = useState(''); const [ruleId, setRuleId] = useState(''); const [open, setOpen] = useState<string | null>(null);
  const q = new URLSearchParams({ limit: '100', ...(status ? { status } : {}), ...(ruleId ? { ruleId } : {}) }).toString();
  const { data: runs = [], error } = useLoad<Run[]>(`${B}/runs?${q}`);
  const { data: detail } = useLoad<Run>(open ? `${B}/runs/${open}` : null);
  const statuses = ['success', 'partial', 'failed', 'skipped_cooldown', 'skipped_rate_limit', 'skipped_depth', 'skipped_condition', 'dry_run', 'interrupted', 'running'];
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <div className="flex flex-col gap-2">
        <div className="flex gap-2">
          <select aria-label={t('history.filterStatus')} className={inputClass} value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t('history.allStatuses')}</option>{statuses.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}</select>
          <select aria-label={t('history.filterRule')} className={inputClass} value={ruleId} onChange={(e) => setRuleId(e.target.value)}><option value="">{t('history.allRules')}</option>{rules.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
        </div>
        {error && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
        {runs.length === 0 && <p className="text-sm text-hud-muted">{t('history.empty')}</p>}
        <ul className="flex flex-col gap-1">
          {runs.map((r) => (
            <li key={r._id}><button type="button" onClick={() => setOpen(r._id)} aria-pressed={open === r._id} className={`flex w-full items-center gap-2 rounded border px-2 py-1 text-left text-sm ${open === r._id ? 'border-hud-accent' : 'border-hud-border'}`}>
              <span className={`w-28 shrink-0 text-xs ${statusTone(r.status)}`}>{t(`status.${r.status}`, { defaultValue: r.status })}</span>
              <span className="min-w-0 flex-1 truncate">{r.ruleName}</span>
              <span className="text-xs text-hud-muted">{new Date(r.startedAt).toLocaleString()}</span>
            </button></li>
          ))}
        </ul>
      </div>
      <div>{open ? (detail ? <RunDetail run={detail} /> : <p className="text-sm text-hud-muted">…</p>) : <p className="text-sm text-hud-muted">{t('history.select')}</p>}</div>
    </div>
  );
}

// ── Onglet 4 : modèles ──────────────────────────────────────────────────────────────────────────────
function Blueprints({ onCloned }: { onCloned: () => void }) {
  const { t, i18n } = useTranslation('mod:automation-engine');
  const isAdmin = useAuthRole(['admin']);
  const { data: list = [] } = useLoad<Blueprint[]>(`${B}/blueprints`, false);
  const [failure, setFailure] = useState<Failure | null>(null); const [done, setDone] = useState<string | null>(null);
  const clone = async (id: string) => { setFailure(null); try { await post(`/blueprints/${id}/clone`, { lang: i18n.language.startsWith('en') ? 'en' : 'fr' }); setDone(id); onCloned(); } catch (e) { setFailure(toFailure(e)); } };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-hud-muted">{t('blueprints.intro')}</p>
      {failure && <FailureView f={failure} />}
      <div className="grid gap-3 sm:grid-cols-2">
        {list.map((b) => (
          <HudPanel key={b.id} title={t(`blueprints.${b.id}.name`)}>
            <p className="text-sm">{t(`blueprints.${b.id}.description`)}</p>
            <p className="mt-2 text-xs text-hud-muted">{t(`category.${b.category}`)}{b.needs.length > 0 && ` · ${t('blueprints.needs')} : ${b.needs.map((n) => t(`blueprints.need.${n}`, { defaultValue: n })).join(', ')}`}</p>
            {b.confirmOnEnable && <p className="mt-1 text-xs text-hud-danger">{t('blueprints.confirmOnEnable')}</p>}
            <div className="mt-2 flex items-center gap-2">
              <Button variant="primary" disabled={!isAdmin} onClick={() => void clone(b.id)}>{t('blueprints.clone')}</Button>
              {done === b.id && <span role="status" className="text-xs text-hud-ok">{t('blueprints.cloned')}</span>}
            </div>
          </HudPanel>
        ))}
      </div>
    </div>
  );
}

// ── Application ─────────────────────────────────────────────────────────────────────────────────────
export default function Workspace(_props: WorkspaceProps) {
  const { t } = useTranslation('mod:automation-engine');
  const isAdmin = useAuthRole(['admin']);
  const [tab, setTab] = useState<Tab>('rules');
  const [editing, setEditing] = useState<Rule | null>(null);
  const [hook, setHook] = useState<string | null>(null);
  const { data: rules = [], reload } = useLoad<Rule[]>(`${B}/rules`);
  const { data: catalog } = useLoad<Catalog>(`${B}/catalog`, false);
  const cat = useMemo<Catalog>(() => catalog ?? { events: [], tools: [] }, [catalog]);
  const tabs: Tab[] = isAdmin ? ['rules', 'builder', 'history', 'blueprints'] : ['rules', 'history'];
  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-4 text-hud-text">
      <h2 className="text-hud-primary">{t('title')}</h2>
      <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-hud-border">
        {tabs.map((x) => (
          <button key={x} role="tab" type="button" aria-selected={tab === x} onClick={() => { setTab(x); if (x !== 'builder') setEditing(null); }}
            className={`px-3 py-1.5 text-sm ${tab === x ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted'}`}>{t(`tabs.${x}`)}</button>
        ))}
      </div>
      {tab === 'rules' && (<>
        {hook && <div role="status" className="rounded border border-hud-accent p-2 text-sm"><p>{t('rules.tokenOnce')}</p><code className="break-all text-xs">{`${window.location.origin}${hook}`}</code></div>}
        <Rules rules={rules} catalog={cat} reload={async () => { await reload(); }} onEdit={(r) => { setEditing(r); setTab('builder'); }} onNew={() => { setEditing(null); setTab('builder'); }} />
      </>)}
      {tab === 'builder' && isAdmin && <Builder key={editing?.id ?? 'new'} rule={editing} catalog={cat} onSaved={(_r, h) => { setHook(h ?? null); setEditing(null); setTab('rules'); void reload(); }} />}
      {tab === 'history' && <History rules={rules} />}
      {tab === 'blueprints' && isAdmin && <Blueprints onCloned={() => { void reload(); }} />}
    </div>
  );
}
