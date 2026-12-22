import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { inputClass } from '@ologicos/sdk';
import { B, useLoad, type ActionStep } from './api';

interface ReportSource { instanceId: string; name: string; templates: { id: string; name: string }[] }
const Field = ({ label, children }: { label: string; children: React.ReactNode }) => <label className="flex flex-col gap-1"><span className="hud-label">{label}</span>{children}</label>;

/** Action « produire un rapport » : choix de l'instance report-builder puis du modèle de rapport à générer. */
export default function ReportAction({ step, onChange }: { step: ActionStep; onChange: (s: ActionStep) => void }) {
  const { t, i18n } = useTranslation('mod:automation-engine');
  const txt = (v: unknown): string => (v && typeof v === 'object' ? String((v as Record<string, string>)[i18n.language?.slice(0, 2)] ?? Object.values(v as object)[0] ?? '') : String(v ?? ''));
  const { data, error } = useLoad<ReportSource[]>(`${B}/report-templates`, false);
  const sources = data ?? [];
  const inst = sources.find((s) => s.instanceId === step.instanceId);
  // Une seule instance : sélection automatique.
  const only = sources.length === 1 ? sources[0].instanceId : null;
  useEffect(() => { if (!step.instanceId && only) onChange({ ...step, instanceId: only }); }, [only]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="grid gap-2 sm:grid-cols-2" data-testid="report-action">
      {sources.length > 1 && (
        <Field label={t('report.instance')}>
          <select className={inputClass} value={step.instanceId ?? ''} onChange={(e) => onChange({ ...step, instanceId: e.target.value, templateId: '' })}>
            <option value="">—</option>{sources.map((s) => <option key={s.instanceId} value={s.instanceId}>{txt(s.name)}</option>)}
          </select>
        </Field>
      )}
      <Field label={t('report.template')}>
        <select className={inputClass} value={step.templateId ?? ''} disabled={!inst} data-testid="report-template" onChange={(e) => onChange({ ...step, templateId: e.target.value })}>
          <option value="">—</option>
          {(inst?.templates ?? []).map((x) => <option key={x.id} value={x.id}>{txt(x.name)}</option>)}
        </select>
      </Field>
      <Field label={t('report.periodDays')}>
        <input className={inputClass} type="number" min={1} max={90} value={step.periodDays ?? 7} onChange={(e) => onChange({ ...step, periodDays: Math.min(90, Math.max(1, Number(e.target.value) || 7)) })} />
      </Field>
      <div className="flex flex-col justify-end gap-1 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={step.includeAiSummary === true} onChange={(e) => onChange({ ...step, includeAiSummary: e.target.checked })} />{t('report.aiSummary')}</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={step.deliver === true} onChange={(e) => onChange({ ...step, deliver: e.target.checked })} />{t('report.deliver')}</label>
      </div>
      {error && <p role="alert" className="text-xs text-hud-danger sm:col-span-2">{t('report.loadError')}</p>}
      {!error && data && sources.length === 0 && <p className="text-xs text-hud-warn sm:col-span-2">{t('report.none')}</p>}
      <p className="text-xs text-hud-muted sm:col-span-2">{t('report.hint')}</p>
    </div>
  );
}
