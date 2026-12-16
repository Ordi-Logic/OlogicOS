import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, useOpenWorkspace } from '@ologicos/sdk';
import { metricText, sevTone, type T, type AiTriage, type Diagnostics, type ImpactItem, type Incident, type MetricState } from './api';

const stateTone: Record<MetricState, string> = { ok: 'text-hud-ok', warn: 'text-hud-warn', danger: 'text-hud-danger', unknown: 'text-hud-muted' };
const Card = ({ title, children, testId }: { title: string; children: React.ReactNode; testId?: string }) => (
  <section className="rounded border border-hud-border p-2" data-testid={testId}>
    <h3 className="hud-label">{title}</h3>
    <div className="mt-1">{children}</div>
  </section>
);

/** En-tête d'identité technique : badges, cible, IP/FQDN et accès au module source. */
export function IdentityHeader({ inc }: { inc: Incident }) {
  const { t } = useTranslation('mod:incident-center');
  const open = useOpenWorkspace();
  const d = inc.diagnostics; const tg = d?.target;
  const badge = 'rounded border border-hud-border px-1.5 py-0.5 text-xs';
  return (
    <div className="flex flex-col gap-2" data-testid="identity-header">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`${badge} ${sevTone(inc.severity)}`}>{t(`severity.${inc.severity}`)}</span>
        <span className={badge}>{t(`status.${inc.status}`)}</span>
        <span className={badge}>{inc.sourceModule}{(tg?.instanceName ?? inc.sourceInstanceName) ? ` / ${tg?.instanceName ?? inc.sourceInstanceName}` : ''}</span>
        {tg?.entityName && <span className={badge}>{tg.entityType ? `${t(`entity.${tg.entityType}`, { defaultValue: tg.entityType })} · ` : ''}{tg.entityName}</span>}
        {(tg?.ipAddress || tg?.fqdn) && <span className={`${badge} font-mono`}>{[tg.ipAddress, tg.fqdn].filter(Boolean).join(' · ')}</span>}
        <span className={`${badge} tabular-nums`}>×{inc.occurrenceCount}</span>
      </div>
      {tg?.deepLink && (
        <div><Button onClick={() => open(tg.deepLink!.moduleId, { instanceId: tg.deepLink!.instanceId ?? undefined })}>{t('forensics.openSource')}</Button></div>
      )}
      {d?.summary && <p className="text-hud-muted">{d.summary}</p>}
      {d?.partial && <p className="text-xs text-hud-warn">{t('forensics.partial')}</p>}
    </div>
  );
}

export function MetricsCard({ d }: { d: Diagnostics }) {
  const { t } = useTranslation('mod:incident-center');
  const rows = d.snapshot.metrics;
  if (!rows.length) return null;
  return (
    <Card title={t('forensics.metrics')} testId="metrics-card">
      <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead><tr className="text-hud-muted"><th>{t('forensics.indicator')}</th><th>{t('forensics.measured')}</th><th>{t('forensics.threshold')}</th><th>{t('forensics.state')}</th></tr></thead>
        <tbody>
          {rows.map((m, k) => (
            <tr key={`${m.label}-${k}`} data-testid="metric-row">
              <td>{t(`metric.${m.label}`, { defaultValue: m.label })}</td>
              <td className="tabular-nums">{m.value}{m.unit === '%' ? '%' : m.unit ? ` ${m.unit}` : ''}</td>
              <td className="tabular-nums text-hud-muted">{m.threshold == null ? '—' : `${m.direction === 'below' ? '< ' : '≥ '}${m.threshold}${m.unit === '%' ? '%' : m.unit ? ` ${m.unit}` : ''}`}</td>
              <td className={stateTone[m.state]}>{t(`metricState.${m.state}`)}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </Card>
  );
}

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* repli ci-dessous */ }
  try {
    const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}

/** Encart terminal : erreur technique / extrait de logs (déjà expurgé côté serveur) avec bouton Copier. */
export function RawErrorCard({ d }: { d: Diagnostics }) {
  const { t } = useTranslation('mod:incident-center');
  const [copied, setCopied] = useState<'ok' | 'ko' | null>(null);
  const raw = d.snapshot.rawError;
  if (!raw) return null;
  return (
    <Card title={t('forensics.rawError')} testId="raw-error-card">
      <div className="flex justify-end">
        <Button variant="ghost" className="!px-2 !py-0.5 text-xs" onClick={() => void copyText(raw).then((ok) => { setCopied(ok ? 'ok' : 'ko'); setTimeout(() => setCopied(null), 2000); })}>
          {copied === 'ok' ? t('forensics.copied') : copied === 'ko' ? t('forensics.copyFailed') : t('forensics.copy')}
        </Button>
      </div>
      <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-hud-border bg-hud-surface p-2 font-mono text-xs text-hud-ok" data-testid="raw-error">{raw}</pre>
    </Card>
  );
}

export function ImpactCard({ d }: { d: Diagnostics }) {
  const { t } = useTranslation('mod:incident-center');
  const open = useOpenWorkspace();
  const { parent, impacted } = d.snapshot.topologyContext;
  if (!parent && !impacted.length) return null;
  const item = (i: ImpactItem, k: string) => (
    <li key={k}>
      {i.moduleId
        ? <button type="button" className="text-left underline decoration-dotted hover:text-hud-accent" onClick={() => open(i.moduleId!, { instanceId: i.instanceId && i.instanceId !== '-' ? i.instanceId : undefined })}>{i.name}</button>
        : i.name}
      {i.entityType && <span className="text-hud-muted"> · {t(`entity.${i.entityType}`, { defaultValue: i.entityType })}</span>}
      {i.severity && <span className={` ${sevTone(i.severity)}`}> · {t(`severity.${i.severity}`)}</span>}
    </li>
  );
  return (
    <Card title={t('forensics.impact')} testId="impact-card">
      {parent && <div className="flex gap-1"><span className="text-hud-muted">{t('forensics.parent')} :</span><ul>{item(parent, 'parent')}</ul></div>}
      {impacted.length > 0 && (
        <div className="mt-1"><span className="text-hud-muted">{t('forensics.impacted', { count: impacted.length })}</span>
          <ul className="list-disc pl-5">{impacted.map((i, k) => item(i, `i${k}`))}</ul></div>
      )}
    </Card>
  );
}

/** Prompt pré-rempli du Co-Pilote : tout le contexte technique de l'incident (déjà expurgé). */
export function copilotPrompt(inc: Incident, lang: string, t: T): string {
  const d = inc.diagnostics!; const tg = d.target;
  const lines = [
    t('forensics.promptIntro', { id: inc.id }),
    `${t(`severity.${inc.severity}`)} · ${inc.eventType} · ${tg.moduleId} / ${tg.instanceName ?? tg.instanceId}`,
    `${tg.entityType ?? ''} ${tg.entityName ?? ''} ${[tg.ipAddress, tg.fqdn].filter(Boolean).join(' ')}`.trim(),
    ...d.snapshot.metrics.map((m) => `- ${metricText(m, t)} (${t('forensics.threshold')}: ${m.threshold ?? '—'})`),
    d.snapshot.rawError ? `${t('forensics.rawError')}:\n${d.snapshot.rawError}` : '',
    d.snapshot.topologyContext.parent ? `${t('forensics.parent')}: ${d.snapshot.topologyContext.parent.name}` : '',
    d.snapshot.topologyContext.impacted.length ? `${t('forensics.impacted', { count: d.snapshot.topologyContext.impacted.length })}: ${d.snapshot.topologyContext.impacted.map((i) => i.name).join(', ')}` : '',
    d.aiTriage?.probableCause ? `${t('forensics.probableCause')}: ${d.aiTriage.probableCause}` : '',
    `${t('detail.timeline')}: ${(inc.timeline ?? []).slice(-8).map((e) => `${e.at} ${e.type}`).join(' | ')}`,
    t('forensics.promptOutro'),
  ];
  void lang;
  return lines.filter(Boolean).join('\n');
}

export function AiTriageCard({ inc, onRetry, canAct }: { inc: Incident; onRetry: () => void; canAct: boolean }) {
  const { t, i18n } = useTranslation('mod:incident-center');
  const open = useOpenWorkspace();
  const d = inc.diagnostics!; const ai: AiTriage | null = d.aiTriage;
  if (!inc.copilotAvailable && !ai) return null;
  return (
    <Card title={t('forensics.ai')} testId="ai-card">
      {!ai && <p className="text-hud-muted">{t('forensics.aiNone')}</p>}
      {ai?.status === 'pending' && <p className="text-hud-muted">{t('forensics.aiPending')}</p>}
      {ai?.status === 'failed' && <p className="text-hud-warn">{t('forensics.aiFailed')}</p>}
      {ai?.status === 'done' && (
        <div className="flex flex-col gap-1">
          <p><span className="text-hud-muted">{t('forensics.probableCause')} : </span>{ai.probableCause}</p>
          {(ai.suggestedChecks?.length ?? 0) > 0 && (<><span className="text-hud-muted">{t('forensics.checks')}</span><ul className="list-disc pl-5">{ai.suggestedChecks!.map((c, k) => <li key={k}>{c}</li>)}</ul></>)}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {inc.copilotAvailable && <Button variant="primary" onClick={() => open('ologicos-copilot', { prompt: copilotPrompt(inc, i18n.language, t) })}>{t('forensics.investigate')}</Button>}
        {inc.copilotAvailable && canAct && ai?.status !== 'pending' && <Button onClick={onRetry}>{t('forensics.retriage')}</Button>}
      </div>
    </Card>
  );
}

export function SuggestedActions({ d }: { d: Diagnostics }) {
  const { t } = useTranslation('mod:incident-center');
  if (!d.suggestedActions.length) return null;
  return (
    <Card title={t('forensics.suggested')} testId="suggested-card">
      <ul className="list-disc pl-5">{d.suggestedActions.map((a, k) => <li key={k}>{a.label} <span className="text-hud-muted">({a.actionType})</span></li>)}</ul>
      <p className="mt-1 text-xs text-hud-muted">{t('forensics.suggestedHint')}</p>
    </Card>
  );
}
