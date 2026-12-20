import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, Button, inputClass } from '@ologicos/sdk';
import { api, langOf, type Workflow, type WorkflowTrace } from '../api';

export interface TestInstance { id: string; name: string; enabled: boolean }
const MAX_TOOLS_SHOWN = 24;

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="flex gap-2"><dt className="hud-label shrink-0">{k}</dt><dd className="min-w-0 break-words">{children}</dd></div>;
}

/**
 * Exécution à blanc : envoie le graphe en cours d'édition (même non enregistré) et un message d'essai ; le serveur ne fait que le routage
 * (un appel au modèle de routage) avec le catalogue réel de l'administrateur. Aucun outil, jamais le modèle principal.
 */
export function TracePanel({ instances, build, result, onResult, labelOf, pathIds }: {
  instances: TestInstance[]; build: () => Workflow | null; result: WorkflowTrace | null; onResult: (r: WorkflowTrace | null) => void; labelOf: (id: string) => string; pathIds: string[];
}) {
  const { t, i18n } = useTranslation('mod:ologicos-copilot');
  const usable = instances.filter((i) => i.enabled);
  const [instanceId, setInstanceId] = useState('');
  const [message, setMessage] = useState('');
  const [state, setState] = useState<'idle' | 'running' | 'error'>('idle');
  const [code, setCode] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const target = instanceId || usable[0]?.id || '';

  const run = async () => {
    const workflow = build();
    if (!workflow || !target || !message.trim()) return;
    setState('running'); setCode(null); onResult(null); setOpen(true);
    try { onResult(await api.testWorkflow({ instanceId: target, message: message.trim(), workflow, language: langOf(i18n.language) })); setState('idle'); }
    catch (e) { setCode(e instanceof ApiError ? e.message : 'error'); setState('error'); }
  };

  const intent = result?.steps.find((s) => s.step === 'intent');
  const collapse = () => { setOpen(false); onResult(null); setState('idle'); setCode(null); }; // la surcouche du canevas disparaît avec le résultat
  if (!open) {
    return (
      <section className="flex items-center gap-2 border-t border-hud-border px-2 py-1 text-xs" data-testid="wf-test" aria-label={t('workflow.test.title')}>
        <span className="hud-label">{t('workflow.test.title')}</span>
        <Button type="button" data-testid="wf-test-open" onClick={() => setOpen(true)}>{t('workflow.test.open')}</Button>
      </section>
    );
  }
  return (
    <section className="border-t border-hud-border p-2 text-xs" data-testid="wf-test" aria-label={t('workflow.test.title')}>
      <div className="flex flex-wrap items-end gap-2">
        <span className="hud-label self-center">{t('workflow.test.title')}</span>
        <select className={`${inputClass} !w-auto`} aria-label={t('workflow.test.instance')} value={target} onChange={(e) => setInstanceId(e.target.value)}>
          {usable.length === 0 && <option value="">{t('workflow.test.noInstance')}</option>}
          {usable.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </select>
        <input className={`${inputClass} min-w-0 flex-1`} maxLength={500} aria-label={t('workflow.test.message')} placeholder={t('workflow.test.placeholder')} value={message}
          onChange={(e) => setMessage(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void run(); }} />
        <Button type="button" variant="primary" disabled={state === 'running' || !target || !message.trim()} onClick={() => void run()}>{state === 'running' ? t('workflow.test.running') : t('workflow.test.run')}</Button>
        {result && <Button type="button" data-testid="wf-test-clear" onClick={() => onResult(null)}>{t('workflow.test.clear')}</Button>}
        <Button type="button" data-testid="wf-test-close" onClick={collapse}>{t('workflow.test.close')}</Button>
      </div>
      <p className="mt-1 text-hud-muted">{t('workflow.test.note')}</p>
      {state === 'error' && <p role="alert" className="mt-1 text-hud-danger">{t(`workflow.errors.${code}`, { defaultValue: t(`errors.${code}`, { defaultValue: t('workflow.test.failed') }) })}</p>}
      {result && (
        <dl className="mt-2 grid gap-1" data-testid="wf-test-result">
          <Row k={t('workflow.test.path')}>{pathIds.length ? pathIds.map(labelOf).join(' → ') : '—'}</Row>
          {pathIds.some((id) => result.nodeOutputs?.[id]) && (
            <Row k={t('workflow.test.outputs')}>
              <div className="grid gap-1" data-testid="wf-node-outputs">
                {pathIds.filter((id) => result.nodeOutputs?.[id]).map((id) => (
                  <details key={id} open={id === pathIds.find((x) => result.nodeOutputs?.[x]?.fallback)}>
                    <summary className="cursor-pointer">{labelOf(id)}</summary>
                    <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-hud-border bg-hud-surface/70 p-1 font-mono">{JSON.stringify(result.nodeOutputs![id], null, 2)}</pre>
                  </details>
                ))}
              </div>
            </Row>
          )}
          {!result.routed
            ? <Row k={t('workflow.test.router')}><span className="text-hud-warn">{t('workflow.test.notRouted')}</span></Row>
            : (
              <>
                <Row k={t('workflow.test.router')}>
                  {intent?.status === 'fallback'
                    ? <span className="text-hud-warn">{t('pipeline.fallback')} — {t(`errors.${intent.reason}`, { defaultValue: t('pipeline.fallbackGeneric') })}</span>
                    : <span className="text-hud-ok">{t('workflow.test.ok', { percent: Math.round((intent?.confidence ?? 0) * 100) })}</span>}
                </Row>
                {intent?.reasoning && <Row k={t('pipeline.reasoning')}>{intent.reasoning}</Row>}
                <Row k={t('pipeline.specialist')}>{result.specialist ? t(`specialists.${result.specialist}.name`, { defaultValue: result.specialist }) : '—'}</Row>
                {result.recipe && <Row k={t('pipeline.recipe')}>{t(`pipeline.recipes.${result.recipe}`, { defaultValue: result.recipe })}</Row>}
              </>
            )}
          <Row k={t('pipeline.toolsLoaded')}>{t('pipeline.loadedOf', { loaded: result.toolCount, total: result.allowedCount })}</Row>
          {result.routed && result.tools.length > 0 && <Row k={t('pipeline.tools')}><span className="font-mono">{result.tools.slice(0, MAX_TOOLS_SHOWN).join(', ')}{result.tools.length > MAX_TOOLS_SHOWN ? ' …' : ''}</span></Row>}
          <Row k={t('pipeline.duration')}>{result.durationMs < 1000 ? `${result.durationMs} ms` : `${(result.durationMs / 1000).toFixed(1)} s`}</Row>
        </dl>
      )}
    </section>
  );
}
