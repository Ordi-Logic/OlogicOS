import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, useAuthRole, useModuleBatchProgress, type ModuleBatchProgress } from '@ologicos/sdk';
import { API, CATALOG_QK, HISTORY_QK, errCode, filterModules, text, toBatch, useCatalog, type Action, type CatalogModule, type Edition, type HistoryRow, type Plan, type StateFilter } from './api';

const EDITIONS = ['all', 'homelab', 'pro', 'enterprise', 'core'] as const;
const STATES: StateFilter[] = ['all', 'installed', 'available', 'updates'];
const STEPS = ['checking', 'downloading', 'building', 'verifying', 'switching', 'restarting', 'completed'];
const useT = () => useTranslation('mod:module-catalog');

function ErrorText({ code, instances }: { code: string; instances?: string[] }) {
  const { t } = useT();
  return (
    <p role="alert" className="text-sm text-hud-danger">
      {t(`errors.${code}`, { defaultValue: t('errors.generic') })}
      {!!instances?.length && ` ${t('blockedBy', { list: instances.join(', ') })}`}
    </p>
  );
}

function Card({ m, picked, locked, onPick, names }: { m: CatalogModule; picked?: Action; locked: boolean; onPick: (a: Action | null) => void; names: Map<string, string> }) {
  const { t, i18n } = useT();
  const removable = !!m.installed && !m.required && !m.local;
  const inUse = m.instances > 0 && !m.singleton;
  const update = m.updateAvailable && m.compatible;
  return (
    <li className={`flex flex-col gap-2 rounded-lg border p-3 ${picked ? 'border-hud-accent bg-hud-accent/10' : 'border-hud-border bg-hud-surface'}`} data-testid={`module-${m.id}`}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-medium">{text(m.name, i18n.language)}</h3>
        <span className="hud-label shrink-0">{t(`edition.${m.edition}`)}</span>
      </div>
      <p className="flex-1 text-xs text-hud-muted">{text(m.description, i18n.language)}</p>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        <span className="font-mono">{t('version', { version: m.installed?.version ?? m.available?.version ?? '—' })}</span>
        {m.installed && <span className={m.installed.error ? 'text-hud-danger' : 'text-hud-ok'}>{t(m.installed.error ? 'inError' : 'installed')}</span>}
        {m.instances > 0 && <span>{t('instances', { count: m.instances })}</span>}
        {m.required && <span className="text-hud-muted">{t('required')}</span>}
        {m.local && <span className="text-hud-muted">{t('local')}</span>}
        {update && <span className="text-hud-warn">{t(m.available!.version === m.installed!.version ? 'newRevision' : 'newVersion', { version: m.available!.version })}</span>}
        {!m.compatible && <span className="text-hud-warn">{t('needsCore', { version: m.available?.minCoreVersion })}</span>}
      </p>
      {m.interactions.length > 0 && <p className="text-xs text-hud-muted" title={m.interactions.map((i) => text(i.note, i18n.language)).join('\n')}>{t('interacts', { list: m.interactions.map((i) => names.get(i.module) ?? i.module).join(', ') })}</p>}
      {!m.required && (
        <div className="flex flex-wrap gap-2">
          {picked ? <Button disabled={locked} onClick={() => onPick(null)}>{t('action.undo')} · {t(`action.${picked}`)}</Button> : (
            <>
              {!m.installed && <Button variant="primary" disabled={locked || !m.compatible} onClick={() => onPick('install')}>{t('action.install')}</Button>}
              {update && <Button variant="primary" disabled={locked} onClick={() => onPick('update')}>{t('action.update')}</Button>}
              {removable && <Button disabled={locked || inUse} title={inUse ? t('hasInstances') : undefined} onClick={() => onPick('remove')}>{t('action.remove')}</Button>}
              {removable && inUse && <span className="self-center text-xs text-hud-muted">{t('hasInstances')}{!!m.instanceNames?.length && ` ${t('blockedBy', { list: m.instanceNames.join(', ') })}`}</span>}
            </>
          )}
        </div>
      )}
    </li>
  );
}

function Review({ plan, onBack, onApply, pending, error }: { plan: Plan; onBack: () => void; onApply: () => void; pending: boolean; error: string | null }) {
  const { t, i18n } = useT();
  const deps = [...new Set(plan.actions.flatMap((a) => a.dependencies ?? []))].sort();
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-hud-accent bg-hud-surface p-4 shadow-hud-glow" aria-label={t('review.title')}>
      <h2 className="hud-label !text-hud-primary">{t('review.title')}</h2>
      <ul className="flex flex-col gap-1 text-sm">
        {plan.actions.map((a) => (
          <li key={a.id}>
            <span className={a.action === 'remove' ? 'text-hud-danger' : 'text-hud-ok'}>{t(`action.${a.action}`)}</span> {text(a.name, i18n.language) || a.id}{' '}
            <span className="font-mono text-xs text-hud-muted">{[a.from, a.to].filter(Boolean).join(' → ')}</span>
            {a.action === 'remove' && <span className="text-xs text-hud-muted"> {t('review.keepsData')}</span>}
            {a.blocks.map((b) => <ErrorText key={b} code={b} instances={a.blockInstances?.[b]} />)}
          </li>
        ))}
      </ul>
      {deps.length > 0 && <p className="text-xs text-hud-muted">{t('review.deps', { list: deps.join(', ') })}</p>}
      <p className="text-sm">{t('review.restart')}</p>
      {plan.blocked && <ErrorText code={plan.blocked} />}
      {error && <ErrorText code={error} />}
      <div className="flex justify-end gap-2">
        <Button onClick={onBack}>{t('review.back')}</Button>
        <Button variant="primary" disabled={!plan.ok || pending} onClick={onApply}>{t('review.apply')}</Button>
      </div>
    </section>
  );
}

function Progress({ p, onDismiss }: { p: Pick<ModuleBatchProgress, 'step' | 'percent' | 'status' | 'message' | 'moduleId'>; onDismiss: () => void }) {
  const { t } = useT();
  const bad = p.status === 'failed' || p.status === 'rolled_back';
  const idx = STEPS.indexOf(p.step);
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-hud-border bg-hud-surface p-4" aria-label={t('progress.title')} aria-live="polite">
      <ol className="flex flex-wrap gap-1.5 text-xs">
        {STEPS.map((s, i) => <li key={s} aria-current={s === p.step ? 'step' : undefined} className={`rounded-md border px-2 py-1 ${p.status === 'completed' || (!bad && i < idx) ? 'border-hud-ok/60 text-hud-ok' : s === p.step ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted'}`}>{t(`steps.${s}`)}</li>)}
        {bad && <li className="rounded-md border border-hud-danger px-2 py-1 text-hud-danger">{t(`steps.${p.status}`)}</li>}
      </ol>
      <div className="h-1.5 overflow-hidden rounded bg-hud-border/50" role="progressbar" aria-label={t('progress.title')} aria-valuenow={p.percent} aria-valuemin={0} aria-valuemax={100}><div className={`h-full transition-all ${bad ? 'bg-hud-danger' : 'bg-hud-accent'}`} style={{ width: `${p.percent}%` }} /></div>
      {p.status === 'running' && p.step === 'restarting' && <p className="text-sm">{t('progress.reconnecting')}</p>}
      {p.status === 'failed' && <ErrorText code={p.message} />}
      {p.status === 'failed' && p.moduleId && <p className="text-sm text-hud-danger">{t('failedModule', { id: p.moduleId })}</p>}
      {p.status === 'completed' && <p className="text-sm">{t('progress.reload')}</p>}
      {p.status !== 'running' && (
        <div className="flex gap-2">
          {p.status === 'completed' && <Button variant="primary" onClick={() => window.location.reload()}>{t('progress.reloadNow')}</Button>}
          <Button onClick={onDismiss}>{t('progress.dismiss')}</Button>
        </div>
      )}
    </section>
  );
}

function History() {
  const { t, i18n } = useT();
  const { data = [] } = useQuery({ queryKey: HISTORY_QK, queryFn: () => apiFetch<HistoryRow[]>(`${API}/history?limit=20`) });
  return (
    <details className="rounded-lg border border-hud-border p-3 text-sm">
      <summary className="hud-label cursor-pointer">{t('history.title')}</summary>
      {data.length === 0 ? <p className="mt-2 text-hud-muted">{t('history.empty')}</p> : data.map((h) => (
        <details key={h.id} className="mt-2 border-t border-hud-border/60 pt-2">
          <summary className="cursor-pointer text-xs">
            {new Date(h.startedAt).toLocaleString(i18n.language)} · <span className={h.status === 'completed' ? 'text-hud-ok' : h.status === 'running' ? 'text-hud-primary' : 'text-hud-danger'}>{t(`history.status_${h.status}`)}</span>
            {h.mode === 'repair' && ` · ${t('history.repair')}`} · {[...(h.batch?.put ?? []).map((m) => `+${m.id}`), ...(h.batch?.remove ?? []).map((id) => `−${id}`)].join(' ')}
          </summary>
          <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-hud-bg/60 p-2 text-xs">{h.logs.map((l) => l.line).join('\n')}</pre>
        </details>
      ))}
    </details>
  );
}

export default function Workspace() {
  const { t, i18n } = useT();
  const qc = useQueryClient();
  const admin = useAuthRole(['admin']);
  const { data, isError, isLoading } = useCatalog(admin);
  const [edition, setEdition] = useState<Edition | 'all'>('all');
  const [state, setState] = useState<StateFilter>('all');
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState<Record<string, Action>>({});
  const [live, setLive] = useState<Pick<ModuleBatchProgress, 'step' | 'percent' | 'status' | 'message'> | null>(null);

  const refresh = useMutation({ mutationFn: () => apiFetch<typeof data>(`${API}/refresh`, { method: 'POST' }), onSuccess: (c) => qc.setQueryData(CATALOG_QK, c) });
  const plan = useMutation({ mutationFn: () => apiFetch<Plan>(`${API}/plan`, { method: 'POST', json: toBatch(cart) }) });
  const apply = useMutation({
    mutationFn: () => apiFetch(`${API}/apply`, { method: 'POST', json: { ...toBatch(cart), expect: plan.data!.expect } }),
    onSuccess: () => { setCart({}); plan.reset(); setLive((l) => l ?? { step: 'checking', percent: 0, status: 'running', message: '' }); },
  });
  useModuleBatchProgress((e) => {
    setLive(e);
    if (e.status !== 'running') { void qc.invalidateQueries({ queryKey: CATALOG_QK }); void qc.invalidateQueries({ queryKey: HISTORY_QK }); }
  });
  // Reprise après rechargement de la page, et repli si l'événement final est émis avant la reconnexion du socket : l'état du serveur fait foi.
  useEffect(() => { if (data?.running) setLive((l) => (l?.status === 'running' ? l : { ...data.running!, status: 'running', message: '' })); }, [data?.running]);
  const running = live?.status === 'running';
  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(() => {
      apiFetch<HistoryRow[]>(`${API}/history?limit=1`).then(([h]) => {
        if (!h || h.status === 'running') return;
        setLive((l) => (l?.status === 'running' ? { step: h.status, percent: h.status === 'completed' ? 100 : l.percent, status: h.status, message: /([A-Z_]{3,})\s*$/.exec(h.logs.at(-1)?.line ?? '')?.[1] ?? 'generic' } : l));
        void qc.invalidateQueries({ queryKey: CATALOG_QK }); void qc.invalidateQueries({ queryKey: HISTORY_QK });
      }).catch(() => { /* serveur en cours de redémarrage */ });
    }, 4000);
    return () => clearInterval(id);
  }, [running, qc]);

  const names = useMemo(() => new Map((data?.modules ?? []).map((m) => [m.id, text(m.name, i18n.language)])), [data, i18n.language]);
  if (!admin) return <p className="p-4 text-sm text-hud-muted">{t('adminOnly')}</p>;
  if (isLoading) return <p className="p-4 text-sm text-hud-muted">{t('loading')}</p>;
  if (isError || !data) return <div className="p-4"><ErrorText code="generic" /></div>;

  const shown = filterModules(data.modules, { edition, state, query });
  const updates = data.modules.filter((m) => m.updateAvailable && m.compatible);
  const count = Object.keys(cart).length;
  const pick = (id: string, a: Action | null) => { plan.reset(); setCart((c) => { const n = { ...c }; if (a) n[id] = a; else delete n[id]; return n; }); };

  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-4 text-hud-text">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex flex-wrap gap-1">
          {EDITIONS.map((e) => <button key={e} type="button" role="tab" aria-selected={edition === e} onClick={() => setEdition(e)} className={`rounded-md border px-3 py-1.5 text-sm ${edition === e ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted'}`}>{t(`edition.${e}`)}</button>)}
        </div>
        <input type="search" aria-label={t('search')} placeholder={t('search')} value={query} onChange={(e) => setQuery(e.target.value)} className={`${inputClass} min-w-40 flex-1`} />
        <select aria-label={t('filter.label')} value={state} onChange={(e) => setState(e.target.value as StateFilter)} className={`${inputClass} !w-auto`}>{STATES.map((s) => <option key={s} value={s}>{t(`filter.${s}`)}</option>)}</select>
        <Button disabled={refresh.isPending || running} onClick={() => refresh.mutate()}>{t('refresh')}</Button>
        {updates.length > 0 && <Button disabled={running} onClick={() => { plan.reset(); setCart((c) => ({ ...c, ...Object.fromEntries(updates.map((m) => [m.id, 'update' as const])) })); }}>{t('action.updateAll', { count: updates.length })}</Button>}
        <span className="font-mono text-xs text-hud-muted">{t('core', { version: data.coreVersion })}</span>
      </div>
      {data.editions.filter((e) => e.error).map((e) => <p key={e.edition} className="text-xs text-hud-warn">{t('sourceError', { edition: t(`edition.${e.edition}`), code: e.error })}</p>)}
      {refresh.isError && <ErrorText code={errCode(refresh.error)} />}
      {data.blocked && !running && <ErrorText code={data.blocked} />}
      {live && <Progress p={live} onDismiss={() => setLive(null)} />}
      {plan.data && <Review plan={plan.data} pending={apply.isPending} error={apply.isError ? errCode(apply.error) : null} onBack={() => plan.reset()} onApply={() => apply.mutate()} />}
      {shown.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-3">
          {shown.map((m) => <Card key={m.id} m={m} names={names} picked={cart[m.id]} locked={running || !!data.blocked} onPick={(a) => pick(m.id, a)} />)}
        </ul>
      )}
      <History />
      {count > 0 && !plan.data && (
        <div className="sticky bottom-0 flex items-center justify-between gap-2 rounded-lg border border-hud-accent bg-hud-surface p-3" aria-label={t('cart.title')} role="region">
          <span className="truncate text-sm">{Object.keys(cart).map((id) => names.get(id) ?? id).join(', ')}</span>
          <span className="flex shrink-0 gap-2">
            {plan.isError && <ErrorText code={errCode(plan.error)} />}
            <Button onClick={() => setCart({})}>{t('cart.clear')}</Button>
            <Button variant="primary" disabled={plan.isPending || running} onClick={() => plan.mutate()}>{t('cart.review', { count })}</Button>
          </span>
        </div>
      )}
    </div>
  );
}
