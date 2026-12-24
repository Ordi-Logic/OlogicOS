// Onglet « Évaluation » : cas de référence du routage (rejoués à blanc) et compteurs de qualité des 30 derniers jours.
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, Button, inputClass, useInstances } from '@ologicos/sdk';
import { api, langOf, MODULE_ID, type EvalCase, type EvalRun } from '../api';

const split = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);
const newCase = (): EvalCase => ({ id: `case-${Date.now().toString(36)}`, message: '', specialist: null, tools: [], targets: [], action: null, enabled: true });

const RESULT_CHARS = 'result_chars_'; // compteurs par outil

export function EvalTab() {
  const { t, i18n } = useTranslation('mod:ologicos-copilot');
  const { data: instances = [] } = useInstances(MODULE_ID);
  const instanceId = (instances.find((i) => i.enabled) ?? instances[0])?.id;
  const [cases, setCases] = useState<EvalCase[]>([]);
  const [totals, setTotals] = useState<Record<string, number>>({});
  const [draft, setDraft] = useState<(EvalCase & { toolsText: string; targetsText: string }) | null>(null);
  const [run, setRun] = useState<EvalRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : 'error');
  const load = useCallback(async () => {
    try {
      const [c, m] = await Promise.all([api.evalCases(), api.metrics()]);
      setCases(c.cases ?? []); setTotals(m.totals ?? {});
    } catch (e) { fail(e); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const edit = (c: EvalCase) => { setError(null); setDraft({ ...c, toolsText: c.tools.join(', '), targetsText: c.targets.join(', ') }); };
  const save = async () => {
    if (!draft) return;
    const { toolsText, targetsText, id, ...body } = draft;
    try { await api.saveEvalCase(id, { ...body, tools: split(toolsText), targets: split(targetsText) }); setDraft(null); setError(null); await load(); } catch (e) { fail(e); }
  };
  const remove = async (id: string) => { try { await api.deleteEvalCase(id); await load(); } catch (e) { fail(e); } };
  const start = async () => {
    if (!instanceId) return;
    setBusy(true); setError(null); setRun(null);
    try { setRun(await api.runEval(instanceId, langOf(i18n.language))); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const result = (id: string) => run?.results.find((r) => r.id === id);
  const set = (patch: Partial<NonNullable<typeof draft>>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const field = (label: string, child: React.ReactNode) => <label className="flex flex-col gap-1 text-xs"><span className="hud-label">{t(label)}</span>{child}</label>;

  const heaviest = Object.entries(totals).filter(([k]) => k.startsWith(RESULT_CHARS)).sort(([, a], [, b]) => b - a).slice(0, 10);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 overflow-y-auto p-4" data-testid="eval-tab">
      <p className="text-xs text-hud-muted">{t('workflow.eval.help')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="primary" disabled={busy || !instanceId || !cases.some((c) => c.enabled)} onClick={() => void start()}>{busy ? t('workflow.eval.running') : t('workflow.eval.run')}</Button>
        <Button type="button" onClick={() => edit(newCase())}>{t('workflow.eval.add')}</Button>
        {run && <span role="status" className={`text-sm ${run.passed === run.total ? 'text-hud-ok' : 'text-hud-warn'}`}>{t('workflow.eval.score', { passed: run.passed, total: run.total })}</span>}
      </div>
      {error && <p role="alert" className="text-xs text-hud-danger">{t(`workflow.errors.${error}`, { defaultValue: t('workflow.errors.error') })}</p>}

      {draft && (
        <fieldset className="grid gap-2 rounded-md border border-hud-accent p-3">
          {field('workflow.eval.message', <textarea className={inputClass} rows={2} maxLength={2000} value={draft.message} onChange={(e) => set({ message: e.target.value })} />)}
          <div className="grid grid-cols-2 gap-2">
            {field('workflow.eval.specialist', <input className={inputClass} value={draft.specialist ?? ''} onChange={(e) => set({ specialist: e.target.value || null })} />)}
            {field('workflow.eval.action', <select className={inputClass} value={draft.action ?? ''} onChange={(e) => set({ action: (e.target.value || null) as EvalCase['action'] })}>
              <option value="">{t('workflow.eval.any')}</option><option value="read">{t('workflow.eval.read')}</option><option value="change">{t('workflow.eval.change')}</option></select>)}
          </div>
          {field('workflow.eval.tools', <input className={inputClass} value={draft.toolsText} onChange={(e) => set({ toolsText: e.target.value })} />)}
          {field('workflow.eval.targets', <input className={inputClass} value={draft.targetsText} onChange={(e) => set({ targetsText: e.target.value })} />)}
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />{t('workflow.eval.enabled')}</label>
          <div className="flex gap-2">
            <Button type="button" variant="primary" disabled={!draft.message.trim()} onClick={() => void save()}>{t('save')}</Button>
            <Button type="button" onClick={() => setDraft(null)}>{t('cancel')}</Button>
          </div>
        </fieldset>
      )}

      <ul className="grid gap-1">
        {cases.length === 0 && <li className="text-xs text-hud-muted">{t('workflow.eval.empty')}</li>}
        {cases.map((c) => {
          const r = result(c.id);
          return (
            <li key={c.id} className={`rounded-md border border-hud-border px-2 py-1 text-sm ${c.enabled ? '' : 'opacity-60'}`} data-testid={`eval-case-${c.id}`}>
              <div className="flex items-center gap-2">
                {r && <span className={r.ok ? 'text-hud-ok' : 'text-hud-danger'}>{r.ok ? t('workflow.eval.pass') : t('workflow.eval.fail')}</span>}
                <span className="min-w-0 flex-1 truncate">{c.message}</span>
                {!c.enabled && <span className="text-xs text-hud-warn">{t('workflow.eval.toReview')}</span>}
                <Button type="button" onClick={() => edit(c)}>{t('workflow.eval.edit')}</Button>
                <Button type="button" onClick={() => void remove(c.id)}>{t('workflow.eval.remove')}</Button>
              </div>
              {r && !r.ok && <p className="text-xs text-hud-danger">{r.failures.map((f) => `${t(`workflow.eval.checks.${f.check}`)}${f.expected ? ` : ${[f.expected].flat().join(', ')}` : ''}${f.got ? ` (${String(f.got)})` : ''}`).join(' · ')}</p>}
            </li>
          );
        })}
      </ul>

      <section>
        <h3 className="hud-label">{t('workflow.eval.metrics')}</h3>
        {Object.keys(totals).length === 0
          ? <p className="text-xs text-hud-muted">{t('workflow.eval.noMetrics')}</p>
          : <dl className="grid grid-cols-2 gap-x-4 text-xs">{Object.entries(totals).filter(([k]) => !k.startsWith(RESULT_CHARS)).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => (
            <div key={k} className="flex justify-between border-b border-hud-border"><dt className="font-mono text-hud-muted">{k}</dt><dd>{v}</dd></div>
          ))}</dl>}
        {heaviest.length > 0 && (
          <>
            <h3 className="hud-label mt-3">{t('workflow.eval.heaviest')}</h3>
            <dl className="text-xs">{heaviest.map(([k, v]) => (
              <div key={k} className="flex justify-between border-b border-hud-border"><dt className="font-mono text-hud-muted">{k.slice(RESULT_CHARS.length)}</dt><dd>{v}</dd></div>
            ))}</dl>
          </>
        )}
      </section>
    </div>
  );
}
