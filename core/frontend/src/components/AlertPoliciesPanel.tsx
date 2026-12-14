import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError } from '../auth/session';
import { Button, inputClass } from './ui';
import type { AlertDefinition, AlertPoliciesView, AlertPolicy, AlertSeverity } from '../types';

type Dict = Record<string, AlertPolicy>;
const SEVERITIES: Array<'default' | AlertSeverity> = ['default', 'info', 'warning', 'critical'];

/** Délai de confirmation (s) : l'alerte est mise en observation à la 1re détection, confirmée (N−1) intervalles plus tard. */
export const confirmDelaySec = (count: number, intervalSec: number) => Math.max(0, count - 1) * intervalSec;

/** Ne conserve que les écarts aux valeurs par défaut du manifeste (même logique que le serveur). */
export function minimize(def: AlertDefinition, p: AlertPolicy): AlertPolicy {
  const out: AlertPolicy = {};
  if (p.enabled !== undefined && p.enabled !== (def.defaultEnabled !== false)) out.enabled = p.enabled;
  if (p.consecutiveCount !== undefined && p.consecutiveCount !== (def.defaultConsecutiveCount ?? 1)) out.consecutiveCount = p.consecutiveCount;
  if (p.cooldownMinutes) out.cooldownMinutes = p.cooldownMinutes;
  if (p.severityOverride && p.severityOverride !== 'default') out.severityOverride = p.severityOverride;
  if (typeof p.thresholdOverride === 'number' && p.thresholdOverride !== def.defaultThreshold?.value) out.thresholdOverride = p.thresholdOverride;
  return out;
}

/** Champ numérique saisissable (vide autorisé pendant la frappe) : ne propose une valeur que si elle est valide et bornée ; rétablit à la sortie. */
function NumField({ id, value, min, max, integer = true, disabled, title, onCommit }: { id: string; value: number; min?: number; max?: number; integer?: boolean; disabled: boolean; title?: string; onCommit: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const parse = (v: string) => { const n = Number(v); return v.trim() !== '' && Number.isFinite(n) && (!integer || Number.isInteger(n)) && (min === undefined || n >= min) && (max === undefined || n <= max) ? n : null; };
  return (
    <input id={id} type="number" inputMode="decimal" className={inputClass} disabled={disabled} min={min} max={max} step={integer ? 1 : 'any'} title={title} value={text}
      onChange={(e) => { setText(e.target.value); const n = parse(e.target.value); if (n !== null) onCommit(n); }}
      onBlur={() => setText(String(value))} />
  );
}

export function AlertPoliciesPanel({ instanceId, definitions, canWrite }: { instanceId: string; definitions: AlertDefinition[]; canWrite: boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const lang = i18n.language.startsWith('en') ? 'en' : 'fr';
  const queryKey = ['alert-policies', instanceId];
  const { data, isLoading, isError } = useQuery({ queryKey, queryFn: () => apiFetch<AlertPoliciesView>(`/api/instances/${instanceId}/alert-policies`) });
  const [draft, setDraft] = useState<Dict>({});
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (data && !dirty) setDraft(data.alertPolicies ?? {}); }, [data, dirty]);

  const save = useMutation({
    mutationFn: (d: Dict) => apiFetch<AlertPoliciesView>(`/api/instances/${instanceId}/alert-policies`, { method: 'PUT', json: { alertPolicies: d } }),
    onSuccess: (v) => { qc.setQueryData(queryKey, v); setDirty(false); setSaved(true); },
  });

  const intervalSec = data?.intervalSec ?? 60;
  const fmt = (sec: number) => {
    if (sec < 60) return t('alerts.duration.s', { n: sec });
    if (sec < 3600) return sec % 60 ? t('alerts.duration.ms', { m: Math.floor(sec / 60), s: sec % 60 }) : t('alerts.duration.m', { n: sec / 60 });
    const h = Math.floor(sec / 3600); const m = Math.round((sec % 3600) / 60);
    return m ? t('alerts.duration.hm', { h, m }) : t('alerts.duration.h', { n: h });
  };
  const patch = (def: AlertDefinition, change: AlertPolicy) => {
    setDraft((d) => ({ ...d, [def.eventKey]: { ...(d[def.eventKey] ?? {}), ...change } }));
    setDirty(true); setSaved(false);
  };
  const setAll = (fn: (def: AlertDefinition) => AlertPolicy) => {
    setDraft(Object.fromEntries(definitions.map((d) => [d.eventKey, fn(d)])));
    setDirty(true); setSaved(false);
  };
  const payload = useMemo(() => Object.fromEntries(definitions.map((d) => [d.eventKey, minimize(d, draft[d.eventKey] ?? {})]).filter(([, p]) => Object.keys(p as object).length)), [definitions, draft]);

  if (isLoading) return <p className="p-2 text-sm text-hud-muted">{t('alerts.loading')}</p>;
  if (isError || !data) return <p role="alert" className="p-2 text-sm text-hud-danger">{t('alerts.loadError')}</p>;
  const err = save.error instanceof ApiError ? save.error.message : save.error ? t('alerts.error') : null;
  const ro = !canWrite;

  return (
    <div className="flex flex-col gap-3" data-testid="alert-policies">
      <div>
        <h3 className="hud-label !text-hud-primary">{t('alerts.title')}</h3>
        <p className="mt-1 text-xs text-hud-muted">{t('alerts.intro')} {t('alerts.interval', { duration: fmt(intervalSec) })}</p>
      </div>
      {!ro && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setAll(() => ({ enabled: true }))}>{t('alerts.enableAll')}</Button>
          <Button onClick={() => setAll(() => ({ enabled: false }))}>{t('alerts.disableAll')}</Button>
          <Button onClick={() => setAll(() => ({}))}>{t('alerts.resetAll')}</Button>
        </div>
      )}
      <ul className="flex flex-col gap-2">
        {definitions.map((def) => {
          const p = draft[def.eventKey] ?? {};
          const enabled = p.enabled ?? def.defaultEnabled !== false;
          const count = p.consecutiveCount ?? def.defaultConsecutiveCount ?? 1;
          const th = def.defaultThreshold;
          const custom = Object.keys(minimize(def, p)).length > 0;
          const id = `alert-${def.eventKey}`;
          return (
            <li key={def.eventKey} className={`rounded-md border p-3 ${enabled ? 'border-hud-border' : 'border-hud-border/50 opacity-70'}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-hud-text">{def.label[lang]} {custom && <span className="ml-1 rounded border border-hud-accent/60 px-1 text-[10px] text-hud-accent">{t('alerts.customized')}</span>}</p>
                  <p className="text-xs text-hud-muted">{def.description[lang]}</p>
                </div>
                <label className="flex shrink-0 items-center gap-2 text-xs text-hud-muted">
                  <input type="checkbox" role="switch" checked={enabled} disabled={ro} aria-label={`${t('alerts.enabled')} — ${def.label[lang]}`} onChange={(e) => patch(def, { enabled: e.target.checked })} />
                  {enabled ? t('alerts.enabled') : t('alerts.disabled')}
                </label>
              </div>
              {enabled && (
                <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="flex flex-col gap-1 text-xs text-hud-muted" htmlFor={`${id}-sev`}>{t('alerts.severity')}
                    <select id={`${id}-sev`} className={inputClass} disabled={ro} value={p.severityOverride ?? 'default'} onChange={(e) => patch(def, { severityOverride: e.target.value as AlertPolicy['severityOverride'] })}>
                      {SEVERITIES.map((s) => <option key={s} value={s}>{t(`alerts.sev.${s}`)}</option>)}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-hud-muted" htmlFor={`${id}-count`}>{t('alerts.consecutive')}
                    <NumField id={`${id}-count`} min={1} max={20} disabled={ro} value={count} title={t('alerts.consecutiveHelp')} onCommit={(n) => patch(def, { consecutiveCount: n })} />
                    <span className="text-[11px]">{count <= 1 ? t('alerts.immediate') : t('alerts.delay', { duration: fmt(confirmDelaySec(count, intervalSec)) })}</span>
                  </label>
                  {th && (
                    <label className="flex flex-col gap-1 text-xs text-hud-muted" htmlFor={`${id}-th`}>{t('alerts.threshold')} ({th.unit})
                      <NumField id={`${id}-th`} integer={false} min={th.min} max={th.max} disabled={ro} value={p.thresholdOverride ?? th.value} onCommit={(n) => patch(def, { thresholdOverride: n })} />
                      <span className="text-[11px]">{t('alerts.thresholdDefault', { value: th.value, unit: th.unit })}{th.min !== undefined && th.max !== undefined ? ` · ${t('alerts.thresholdRange', { min: th.min, max: th.max })}` : ''}</span>
                    </label>
                  )}
                  <label className="flex flex-col gap-1 text-xs text-hud-muted" htmlFor={`${id}-cd`}>{t('alerts.cooldown')}
                    <NumField id={`${id}-cd`} min={0} max={1440} disabled={ro} value={p.cooldownMinutes ?? 0} title={t('alerts.cooldownHelp')} onCommit={(n) => patch(def, { cooldownMinutes: n })} />
                  </label>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!ro && (
        <div className="flex items-center justify-end gap-3">
          {err && <span role="alert" className="text-xs text-hud-danger">{err}</span>}
          {saved && !dirty && <span role="status" className="text-xs text-hud-ok">{t('alerts.saved')}</span>}
          {dirty && <span className="text-xs text-hud-warn">{t('alerts.unsaved')}</span>}
          <Button variant="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate(payload as Dict)}>{t('alerts.save')}</Button>
        </div>
      )}
    </div>
  );
}
