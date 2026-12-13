import { useTranslation } from 'react-i18next';
import { fmtNum, type PlanSummary } from '../useMongo';

/** Panneau Explain Plan : IXSCAN (index utilisé) vs COLLSCAN (parcours complet). */
export default function ExplainPanel({ plan }: { plan: PlanSummary }) {
  const { t } = useTranslation('mod:mongodb-manager');
  const tone = plan.collScan ? 'border-hud-warn text-hud-warn' : plan.usesIndex ? 'border-hud-ok text-hud-ok' : 'border-hud-border text-hud-muted';
  const label = plan.collScan ? t('explain.collScan') : plan.usesIndex ? t('explain.indexScan') : t('explain.other', { stage: plan.stage ?? '—' });
  return (
    <div className="flex flex-col gap-2 rounded border border-hud-border p-3" data-testid="mongo-explain">
      <div className="flex items-center gap-3">
        <span className="hud-label">{t('explain.title')}</span>
        <span className={`rounded border px-2 py-0.5 text-xs font-medium ${tone}`} data-testid="mongo-explain-stage">{plan.stage ?? '—'}</span>
        <span className={`text-sm ${tone.split(' ')[1]}`}>{label}</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        <div><dt className="text-hud-muted">{t('explain.docsExamined')}</dt><dd className="tabular-nums" data-testid="mongo-explain-docs">{fmtNum(plan.totalDocsExamined)}</dd></div>
        <div><dt className="text-hud-muted">{t('explain.keysExamined')}</dt><dd className="tabular-nums">{fmtNum(plan.totalKeysExamined)}</dd></div>
        <div><dt className="text-hud-muted">{t('explain.returned')}</dt><dd className="tabular-nums">{fmtNum(plan.nReturned)}</dd></div>
        <div><dt className="text-hud-muted">{t('explain.timeMs')}</dt><dd className="tabular-nums">{fmtNum(plan.executionTimeMillis)}</dd></div>
      </dl>
      {plan.indexName && <p className="text-xs text-hud-muted">{t('explain.index', { name: plan.indexName })}</p>}
      {plan.collScan && <p className="text-xs text-hud-warn">{t('explain.hint')}</p>}
    </div>
  );
}
