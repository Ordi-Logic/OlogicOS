import { useTranslation } from 'react-i18next';
import { statusTone, type Run } from './api';

const Json = ({ v }: { v: unknown }) => <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border border-hud-border bg-hud-bg/40 p-2 text-xs text-hud-text">{JSON.stringify(v, null, 2)}</pre>;

/** Vue étape par étape d'une exécution (réelle ou simulation). */
export default function RunDetail({ run }: { run: Run }) {
  const { t, i18n } = useTranslation('mod:automation-engine');
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="run-detail">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-hud-primary">{run.ruleName}</span>
        <span className={statusTone(run.status)}>{t(`status.${run.status}`, { defaultValue: run.status })}</span>
        {run.dryRun && <span className="rounded border border-hud-border px-1.5 text-xs text-hud-muted">{t('history.dryRun')}</span>}
        <span className="text-hud-muted">{new Date(run.startedAt).toLocaleString(i18n.language)}{run.durationMs !== undefined ? ` · ${run.durationMs} ${t('unit.ms')}` : ''}</span>
      </div>
      {!!run.suppressed && <p className="text-xs text-hud-warn">{t('history.suppressed', { count: run.suppressed })}</p>}
      <p className="text-xs text-hud-muted">{t('history.trigger')} : {t(`trigger.type.${run.trigger.type}`, { defaultValue: run.trigger.type })}{run.trigger.eventType ? ` · ${run.trigger.eventType}` : ''}</p>
      {run.conditions && !!run.conditions.details.length && (
        <details className="text-xs"><summary className="cursor-pointer text-hud-muted">{t('history.conditions')} — {run.conditions.pass ? t('history.conditionsPass') : t('history.conditionsFail')}</summary><Json v={run.conditions.details} /></details>
      )}
      <ol className="flex flex-col gap-1">
        {run.steps.map((s, i) => (
          <li key={`${s.stepId}-${i}`} className={`rounded border border-hud-border p-2 ${s.parentId ? 'ml-4' : ''}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-hud-text">{s.name || s.stepId}</span>
              <span className="text-xs text-hud-muted">{t(`action.type.${s.type}`, { defaultValue: s.type })}</span>
              <span className={`text-xs ${statusTone(s.status)}`}>{t(`stepStatus.${s.status}`, { defaultValue: s.status })}</span>
              {s.durationMs !== undefined && <span className="text-xs tabular-nums text-hud-muted">{s.durationMs} {t('unit.ms')}</span>}
            </div>
            {s.error && <p role="alert" className="mt-1 text-xs text-hud-danger">{t(`errors.${s.error.split(' ')[0]}`, { defaultValue: s.error })}</p>}
            {s.input !== undefined && <details className="mt-1 text-xs"><summary className="cursor-pointer text-hud-muted">{t('history.arguments')}</summary><Json v={s.input} /></details>}
            {s.output !== undefined && <details className="mt-1 text-xs"><summary className="cursor-pointer text-hud-muted">{t('history.result')}</summary><Json v={s.output} /></details>}
          </li>
        ))}
      </ol>
    </div>
  );
}
