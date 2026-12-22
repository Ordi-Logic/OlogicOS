import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, IconButton, IntegrationPicker, inputClass, useInstances } from '@ologicos/sdk';
import CronBuilder from './CronBuilder';
import ReportAction from './ReportAction';
import ArgsForm, { VarInsert, type Variable } from './ArgsForm';
import { emptyDraft, parseDetail, post, put, toFailure, type ActionStep, type Catalog, type Condition, type Failure, type Rule, type RuleDraft, type StepType, type ToolDef, type Trigger } from './api';

const OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'startsWith', 'endsWith', 'in', 'exists'];
const CATEGORIES = ['energy', 'thermal', 'security', 'maintenance', 'network', 'custom'];
const TRIGGERS: Trigger['type'][] = ['module_event', 'schedule', 'webhook', 'manual'];
const STEP_TYPES: StepType[] = ['mcp_tool', 'delay', 'notification', 'notify', 'send_email', 'store_file', 'http_webhook', 'generate_report', 'parallel'];

const Connector = () => <div aria-hidden className="mx-auto flex flex-col items-center"><div className="h-4 w-px bg-hud-accent" /><div className="h-2 w-2 rotate-45 border-b border-r border-hud-accent" /></div>;
const flatten = (o: unknown, prefix = '', depth = 0): string[] => (o && typeof o === 'object' && !Array.isArray(o) && depth < 3
  ? Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? flatten(v, `${prefix}${k}.`, depth + 1) : [`${prefix}${k}`])) : []);

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="flex flex-col gap-1"><span className="hud-label">{label}</span>{children}</label>;
}

// ── Bloc 1 : déclencheur ────────────────────────────────────────────────────────────────────────────
function TriggerBlock({ draft, set, catalog }: { draft: RuleDraft; set: (t: Trigger) => void; catalog: Catalog }) {
  const { t } = useTranslation('mod:automation-engine');
  const tr = draft.trigger;
  const modules = useMemo(() => [...new Set(catalog.events.map((e) => e.moduleId ?? 'core'))].sort(), [catalog]);
  const [mod, setMod] = useState(() => (tr.eventType ? (catalog.events.find((e) => e.type === tr.eventType)?.moduleId ?? 'core') : modules[0] ?? ''));
  const events = catalog.events.filter((e) => (e.moduleId ?? 'core') === mod);
  const sample = catalog.events.find((e) => e.type === tr.eventType)?.sample;
  const { data: insts = [] } = useInstances(mod === 'core' ? undefined : mod);
  return (
    <HudPanel title={`1 · ${t('builder.trigger')}`}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('builder.triggerType')}>
          <select className={inputClass} value={tr.type} onChange={(e) => set({ type: e.target.value as Trigger['type'], ...(e.target.value === 'module_event' ? { eventType: '' } : e.target.value === 'schedule' ? { cron: '0 3 * * *' } : {}) })}>
            {TRIGGERS.map((x) => <option key={x} value={x}>{t(`trigger.type.${x}`)}</option>)}
          </select>
        </Field>
        {tr.type === 'module_event' && (<>
          <Field label={t('builder.module')}>
            <select className={inputClass} value={mod} onChange={(e) => { setMod(e.target.value); set({ type: 'module_event', eventType: '' }); }}>
              {modules.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </Field>
          <Field label={t('builder.event')}>
            <select className={inputClass} value={tr.eventType ?? ''} onChange={(e) => set({ ...tr, eventType: e.target.value })}>
              <option value="">—</option>
              {mod !== 'core' && <option value={`${mod}.*`}>{`${mod}.*`}</option>}
              {events.map((e) => <option key={e.type} value={e.type}>{e.type}</option>)}
            </select>
          </Field>
          <Field label={t('builder.sourceInstance')}>
            <select className={inputClass} value={tr.sourceInstanceId ?? ''} onChange={(e) => set({ ...tr, sourceModuleId: e.target.value ? mod : undefined, sourceInstanceId: e.target.value || undefined })}>
              <option value="">{t('builder.anyInstance')}</option>
              {insts.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
          </Field>
        </>)}
        {tr.type === 'schedule' && (<>
          {tr.everySec === undefined ? <CronBuilder value={tr.cron ?? ''} onChange={(cron) => set({ type: 'schedule', cron })} /> : <p className="text-xs text-hud-muted sm:col-span-2">{t('builder.cronDisabledByInterval')}</p>}
          <Field label={t('builder.everySec')}>
            <input className={inputClass} type="number" min={10} value={tr.everySec ?? ''} onChange={(e) => set(e.target.value ? { type: 'schedule', everySec: Number(e.target.value) } : { type: 'schedule', cron: '0 3 * * *' })} />
          </Field>
        </>)}
        {tr.type === 'webhook' && <p className="text-xs text-hud-muted sm:col-span-2">{draft.id ? t('builder.webhookSaved', { hint: tr.tokenHint ?? '' }) : t('builder.webhookNew')}</p>}
        {tr.type === 'manual' && <p className="text-xs text-hud-muted sm:col-span-2">{t('builder.manualHint')}</p>}
      </div>
      {tr.type === 'module_event' && (
        <div className="mt-3">
          <p className="hud-label">{t('builder.samplePayload')}</p>
          {sample ? <pre data-testid="sample" className="max-h-40 overflow-auto rounded border border-hud-border bg-hud-bg/40 p-2 text-xs">{JSON.stringify(sample, null, 2)}</pre> : <p className="text-xs text-hud-muted">{t('builder.noSample')}</p>}
        </div>
      )}
    </HudPanel>
  );
}

// ── Bloc 2 : conditions ─────────────────────────────────────────────────────────────────────────────
function ConditionRow({ c, onChange, onRemove, fields, tools }: { c: Condition; onChange: (c: Condition) => void; onRemove: () => void; fields: string[]; tools: ToolDef[] }) {
  const { t } = useTranslation('mod:automation-engine');
  const [argsText, setArgsText] = useState(() => JSON.stringify(c.arguments ?? {}));
  const readTools = tools.filter((x) => x.readOnly);
  const val = (v: unknown) => (v === undefined || v === null ? '' : String(v));
  const num = (raw: string): unknown => (raw !== '' && /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw === 'true' ? true : raw === 'false' ? false : raw);
  return (
    <div className="flex flex-wrap items-end gap-2 rounded border border-hud-border p-2">
      <Field label={t('builder.condKind')}>
        <select className={inputClass} value={c.kind} onChange={(e) => onChange({ kind: e.target.value as Condition['kind'], op: 'eq' })}>
          {['payload', 'time', 'mcp'].map((k) => <option key={k} value={k}>{t(`condition.kind.${k}`)}</option>)}
        </select>
      </Field>
      {c.kind === 'payload' && (
        <Field label={t('builder.field')}>
          <input className={inputClass} list={`fields-${fields.length}`} value={c.path ?? ''} onChange={(e) => onChange({ ...c, path: e.target.value })} placeholder="temperature" />
          <datalist id={`fields-${fields.length}`}>{fields.map((f) => <option key={f} value={f} />)}</datalist>
        </Field>
      )}
      {c.kind === 'time' && (<>
        <Field label={t('builder.from')}><input type="time" className={inputClass} value={c.from ?? ''} onChange={(e) => onChange({ ...c, from: e.target.value })} /></Field>
        <Field label={t('builder.to')}><input type="time" className={inputClass} value={c.to ?? ''} onChange={(e) => onChange({ ...c, to: e.target.value })} /></Field>
      </>)}
      {c.kind === 'mcp' && (<>
        <Field label={t('builder.tool')}>
          <select className={inputClass} value={c.toolName ?? ''} onChange={(e) => onChange({ ...c, toolName: e.target.value })}>
            <option value="">—</option>{readTools.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
          </select>
        </Field>
        <Field label={t('builder.instanceId')}><input className={inputClass} value={c.instanceId ?? ''} placeholder="{{trigger.instanceId}}" onChange={(e) => onChange({ ...c, instanceId: e.target.value })} /></Field>
        <Field label={t('builder.argumentsJson')}>
          <input className={inputClass} value={argsText} onChange={(e) => { setArgsText(e.target.value); try { const o = JSON.parse(e.target.value) as Record<string, unknown>; onChange({ ...c, arguments: o }); } catch { /* saisie en cours */ } }} />
        </Field>
        <Field label={t('builder.resultPath')}><input className={inputClass} value={c.path ?? ''} placeholder="host.isTrusted" onChange={(e) => onChange({ ...c, path: e.target.value })} /></Field>
      </>)}
      {c.kind !== 'time' && (<>
        <Field label={t('builder.operator')}>
          <select className={inputClass} value={c.op ?? 'eq'} onChange={(e) => onChange({ ...c, op: e.target.value })}>{OPS.map((o) => <option key={o} value={o}>{t(`condition.op.${o}`)}</option>)}</select>
        </Field>
        <Field label={t('builder.value')}><input className={inputClass} value={val(c.value)} onChange={(e) => onChange({ ...c, value: num(e.target.value) })} /></Field>
      </>)}
      <IconButton icon="trash" label={t('builder.removeCondition')} onClick={onRemove} />
    </div>
  );
}

function ConditionsBlock({ draft, set, catalog }: { draft: RuleDraft; set: (c: RuleDraft['conditions']) => void; catalog: Catalog }) {
  const { t } = useTranslation('mod:automation-engine');
  const g = draft.conditions;
  const fields = useMemo(() => flatten(catalog.events.find((e) => e.type === draft.trigger.eventType)?.sample), [catalog, draft.trigger.eventType]);
  const upd = (i: number, c: Condition) => set({ ...g, items: g.items.map((x, j) => (j === i ? c : x)) });
  return (
    <HudPanel title={`2 · ${t('builder.conditions')}`}>
      <div className="mb-2 flex items-center gap-2">
        <span className="hud-label">{t('builder.match')}</span>
        <select aria-label={t('builder.match')} className={`${inputClass} !w-auto`} value={g.operator} onChange={(e) => set({ ...g, operator: e.target.value as 'AND' | 'OR' })}>
          <option value="AND">{t('builder.and')}</option><option value="OR">{t('builder.or')}</option>
        </select>
      </div>
      <div className="flex flex-col gap-2">
        {g.items.length === 0 && <p className="text-xs text-hud-muted">{t('builder.noConditions')}</p>}
        {g.items.map((c, i) => <ConditionRow key={i} c={c} fields={fields} tools={catalog.tools} onChange={(x) => upd(i, x)} onRemove={() => set({ ...g, items: g.items.filter((_, j) => j !== i) })} />)}
        <div><Button disabled={g.items.length >= 20} onClick={() => set({ ...g, items: [...g.items, { kind: 'payload', path: '', op: 'eq', value: '' }] })}>{t('builder.addCondition')}</Button></div>
      </div>
    </HudPanel>
  );
}

// ── Bloc 3 : actions ────────────────────────────────────────────────────────────────────────────────
function StepEditor({ step, onChange, catalog, vars }: { step: ActionStep; onChange: (s: ActionStep) => void; catalog: Catalog; vars: Variable[] }) {
  const { t } = useTranslation('mod:automation-engine');
  const tool = catalog.tools.find((x) => x.name === step.toolName);
  const { data: insts = [] } = useInstances(tool?.moduleId ?? undefined);
  const append = (k: 'title' | 'message' | 'url', v: string) => onChange({ ...step, [k]: `${step[k] ?? ''}${v}` });
  const modules = [...new Set(catalog.tools.map((x) => x.moduleId ?? 'core'))].sort();
  const [mod, setMod] = useState(() => tool?.moduleId ?? modules[0] ?? '');
  const [headersText, setHeadersText] = useState(() => JSON.stringify(step.headers ?? {}));
  const [bodyText, setBodyText] = useState(() => (step.body === undefined ? '' : JSON.stringify(step.body)));
  switch (step.type) {
    case 'mcp_tool': return (
      <div className="flex flex-col gap-2">
        <div className="grid gap-2 sm:grid-cols-3">
          <Field label={t('builder.module')}>
            <select className={inputClass} value={mod} onChange={(e) => { setMod(e.target.value); onChange({ ...step, toolName: '', arguments: {} }); }}>{modules.map((m) => <option key={m} value={m}>{m}</option>)}</select>
          </Field>
          <Field label={t('builder.tool')}>
            <select className={inputClass} value={step.toolName ?? ''} onChange={(e) => onChange({ ...step, toolName: e.target.value, arguments: {} })}>
              <option value="">—</option>{catalog.tools.filter((x) => (x.moduleId ?? 'core') === mod).map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
            </select>
          </Field>
          {tool?.moduleId !== null && (
            <Field label={t('builder.instanceId')}>
              <select className={inputClass} value={step.instanceId ?? ''} onChange={(e) => onChange({ ...step, instanceId: e.target.value })}>
                <option value="">—</option><option value="{{trigger.instanceId}}">{t('builder.triggerInstance')}</option>
                {insts.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </select>
            </Field>
          )}
        </div>
        {tool && <p className="text-xs text-hud-muted">{tool.description}{tool.destructive && <span className="ml-2 rounded border border-hud-danger px-1 text-hud-danger">{t('builder.destructive')}</span>}</p>}
        {tool && <ArgsForm tool={tool} value={step.arguments ?? {}} vars={vars} onChange={(a) => onChange({ ...step, arguments: a })} />}
      </div>
    );
    case 'delay': return <Field label={t('builder.seconds')}><input type="number" min={1} max={300} className={inputClass} value={step.seconds ?? ''} onChange={(e) => onChange({ ...step, seconds: Number(e.target.value) })} /></Field>;
    case 'notification': return (
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label={t('builder.severity')}><select className={inputClass} value={step.severity ?? 'info'} onChange={(e) => onChange({ ...step, severity: e.target.value as ActionStep['severity'] })}>{['info', 'warning', 'critical'].map((s) => <option key={s} value={s}>{t(`severity.${s}`)}</option>)}</select></Field>
        <div className="flex items-end gap-1"><Field label={t('builder.title')}><input className={inputClass} value={step.title ?? ''} onChange={(e) => onChange({ ...step, title: e.target.value })} /></Field><VarInsert vars={vars} label={t('builder.insertVarFor', { field: t('builder.title') })} onPick={(v) => append('title', v)} /></div>
        <div className="flex items-end gap-1 sm:col-span-2"><div className="flex-1"><Field label={t('builder.message')}><input className={inputClass} value={step.message ?? ''} onChange={(e) => onChange({ ...step, message: e.target.value })} /></Field></div><VarInsert vars={vars} label={t('builder.insertVarFor', { field: t('builder.message') })} onPick={(v) => append('message', v)} /></div>
      </div>
    );
    case 'notify': return (
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="sm:col-span-2"><IntegrationPicker category="notification" label={t('builder.integrationNotify')} value={step.instanceId ? [step.instanceId] : []} onChange={(ids) => onChange({ ...step, instanceId: ids[0] ?? '' })} /></div>
        <Field label={t('builder.severity')}><select className={inputClass} value={step.severity ?? 'info'} onChange={(e) => onChange({ ...step, severity: e.target.value as ActionStep['severity'] })}>{['info', 'warning', 'critical'].map((s) => <option key={s} value={s}>{t(`severity.${s}`)}</option>)}</select></Field>
        <div className="flex items-end gap-1"><Field label={t('builder.title')}><input className={inputClass} value={step.title ?? ''} onChange={(e) => onChange({ ...step, title: e.target.value })} /></Field><VarInsert vars={vars} label={t('builder.insertVarFor', { field: t('builder.title') })} onPick={(v) => append('title', v)} /></div>
        <div className="flex items-end gap-1 sm:col-span-2"><div className="flex-1"><Field label={t('builder.message')}><input className={inputClass} value={step.message ?? ''} onChange={(e) => onChange({ ...step, message: e.target.value })} /></Field></div><VarInsert vars={vars} label={t('builder.insertVarFor', { field: t('builder.message') })} onPick={(v) => append('message', v)} /></div>
      </div>
    );
    case 'send_email': return (
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="sm:col-span-2"><IntegrationPicker category="email" label={t('builder.integrationEmail')} value={step.instanceId ? [step.instanceId] : []} onChange={(ids) => onChange({ ...step, instanceId: ids[0] ?? '' })} /></div>
        <Field label={t('builder.emailTo')}><input className={inputClass} value={step.to ?? ''} placeholder={t('builder.emailToHint')} onChange={(e) => onChange({ ...step, to: e.target.value })} /></Field>
        <Field label={t('builder.severity')}><select className={inputClass} value={step.severity ?? 'info'} onChange={(e) => onChange({ ...step, severity: e.target.value as ActionStep['severity'] })}>{['info', 'warning', 'critical'].map((s) => <option key={s} value={s}>{t(`severity.${s}`)}</option>)}</select></Field>
        <div className="sm:col-span-2"><Field label={t('builder.emailSubject')}><input className={inputClass} value={step.subject ?? ''} maxLength={200} onChange={(e) => onChange({ ...step, subject: e.target.value })} /></Field></div>
        <div className="sm:col-span-2"><Field label={t('builder.emailBody')}><textarea className={inputClass} rows={3} value={step.body as string ?? ''} maxLength={5000} onChange={(e) => onChange({ ...step, body: e.target.value })} /></Field></div>
      </div>
    );
    case 'store_file': return (
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="sm:col-span-2"><IntegrationPicker category="storage" label={t('builder.integrationStorage')} value={step.instanceId ? [step.instanceId] : []} onChange={(ids) => onChange({ ...step, instanceId: ids[0] ?? '' })} /></div>
        <Field label={t('builder.filePath')}><input className={inputClass} value={step.path ?? ''} placeholder="automation/{{trigger.type}}" onChange={(e) => onChange({ ...step, path: e.target.value })} /></Field>
        <Field label={t('builder.fileName')}><input className={inputClass} value={step.filename ?? ''} onChange={(e) => onChange({ ...step, filename: e.target.value })} /></Field>
        <Field label={t('builder.fileType')}><select className={inputClass} value={step.contentType ?? 'text/plain'} onChange={(e) => onChange({ ...step, contentType: e.target.value })}>{['text/plain', 'application/json', 'text/csv', 'text/markdown', 'text/html'].map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>
        <div className="sm:col-span-2"><Field label={t('builder.fileContent')}><textarea className={`${inputClass} font-mono`} rows={4} value={step.content ?? ''} maxLength={20000} onChange={(e) => onChange({ ...step, content: e.target.value })} /></Field></div>
      </div>
    );
    case 'http_webhook': return (
      <div className="grid gap-2 sm:grid-cols-4">
        <Field label={t('builder.method')}><select className={inputClass} value={step.method ?? 'POST'} onChange={(e) => onChange({ ...step, method: e.target.value as 'GET' | 'POST' })}><option>POST</option><option>GET</option></select></Field>
        <div className="flex items-end gap-1 sm:col-span-3"><div className="flex-1"><Field label={t('builder.url')}><input className={inputClass} value={step.url ?? ''} autoComplete="off" onChange={(e) => onChange({ ...step, url: e.target.value })} /></Field></div><VarInsert vars={vars} label={t('builder.insertVarFor', { field: 'url' })} onPick={(v) => append('url', v)} /></div>
        <p className="text-xs text-hud-muted sm:col-span-4">{t('builder.secretHint')}</p>
        <div className="sm:col-span-2"><Field label={t('builder.headersJson')}><input className={inputClass} value={headersText} onChange={(e) => { setHeadersText(e.target.value); try { onChange({ ...step, headers: JSON.parse(e.target.value) as Record<string, string> }); } catch { /* saisie en cours */ } }} /></Field></div>
        <div className="sm:col-span-2"><Field label={t('builder.bodyJson')}><input className={inputClass} value={bodyText} onChange={(e) => { setBodyText(e.target.value); try { onChange({ ...step, body: e.target.value ? JSON.parse(e.target.value) : undefined }); } catch { /* saisie en cours */ } }} /></Field></div>
      </div>
    );
    case 'generate_report': return <ReportAction step={step} onChange={onChange} />;
    case 'parallel': return (
      <div className="flex flex-col gap-2 border-l-2 border-hud-accent pl-3">
        <p className="text-xs text-hud-muted">{t('builder.parallelHint')}</p>
        {(step.steps ?? []).map((c, i) => (
          <StepCard key={c.stepId} step={c} catalog={catalog} vars={vars}
            onChange={(x) => onChange({ ...step, steps: (step.steps ?? []).map((y, j) => (j === i ? x : y)) })}
            onRemove={() => onChange({ ...step, steps: (step.steps ?? []).filter((_, j) => j !== i) })} />
        ))}
        <div><Button disabled={(step.steps?.length ?? 0) >= 10} onClick={() => onChange({ ...step, steps: [...(step.steps ?? []), newStep('mcp_tool', `${step.stepId}_${(step.steps?.length ?? 0) + 1}`)] })}>{t('builder.addParallel')}</Button></div>
      </div>
    );
    default: return null;
  }
}

const newStep = (type: StepType, stepId: string): ActionStep => ({
  stepId, name: '', type, onError: 'stop',
  ...(type === 'generate_report' ? { instanceId: '', templateId: '', periodDays: 7 } : type === 'delay' ? { seconds: 15 } : type === 'notification' ? { severity: 'info' as const, title: '', message: '' } : type === 'http_webhook' ? { method: 'POST' as const, url: '', headers: {} } : type === 'notify' ? { severity: 'info' as const, instanceId: '', title: '', message: '' } : type === 'send_email' ? { instanceId: '', to: '', subject: '', body: '', severity: 'info' as const } : type === 'store_file' ? { instanceId: '', path: '', filename: '', content: '', contentType: 'text/plain' } : type === 'mcp_tool' ? { toolName: '', instanceId: '', arguments: {} } : { steps: [] }),
});

function StepCard({ step, onChange, onRemove, onMove, catalog, vars }: { step: ActionStep; onChange: (s: ActionStep) => void; onRemove: () => void; onMove?: (d: -1 | 1) => void; catalog: Catalog; vars: Variable[] }) {
  const { t } = useTranslation('mod:automation-engine');
  return (
    <div className="rounded border border-hud-border p-2" data-testid="step-card">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="rounded bg-hud-accent/20 px-1.5 text-xs text-hud-primary">{t(`action.type.${step.type}`)}</span>
        <input aria-label={t('builder.stepName')} className={`${inputClass} !w-48`} value={step.name} placeholder={t('builder.stepName')} onChange={(e) => onChange({ ...step, name: e.target.value })} />
        <code className="text-xs text-hud-muted">{step.stepId}</code>
        <select aria-label={t('builder.onError')} className={`${inputClass} !w-auto`} value={step.onError} onChange={(e) => onChange({ ...step, onError: e.target.value as 'stop' | 'continue' })}>
          <option value="stop">{t('builder.onErrorStop')}</option><option value="continue">{t('builder.onErrorContinue')}</option>
        </select>
        <span className="ml-auto flex">
          {onMove && <><Button className="!px-2 !py-0.5" aria-label={t('builder.moveUp')} title={t('builder.moveUp')} onClick={() => onMove(-1)}>↑</Button><Button className="!px-2 !py-0.5" aria-label={t('builder.moveDown')} title={t('builder.moveDown')} onClick={() => onMove(1)}>↓</Button></>}
          <IconButton icon="trash" label={t('builder.removeStep')} onClick={onRemove} />
        </span>
      </div>
      <StepEditor step={step} onChange={onChange} catalog={catalog} vars={vars} />
    </div>
  );
}

function ActionsBlock({ draft, set, catalog, vars }: { draft: RuleDraft; set: (a: ActionStep[]) => void; catalog: Catalog; vars: Variable[] }) {
  const { t } = useTranslation('mod:automation-engine');
  const [kind, setKind] = useState<StepType>('mcp_tool');
  const next = () => { const all = JSON.stringify(draft.actions); let n = draft.actions.length + 1; while (all.includes(`"s${n}"`)) n++; return `s${n}`; };
  const move = (i: number, d: -1 | 1) => { const a = [...draft.actions]; const j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j]!, a[i]!]; set(a); };
  const stepVars: Variable[] = [...vars, ...draft.actions.map((a) => ({ value: `{{steps.${a.stepId}.output}}`, label: `${a.stepId} → ${t('builder.output')}` }))];
  return (
    <HudPanel title={`3 · ${t('builder.actions')}`}>
      <div className="flex flex-col gap-2">
        {draft.actions.length === 0 && <p className="text-xs text-hud-muted">{t('builder.noActions')}</p>}
        {draft.actions.map((s, i) => (
          <StepCard key={s.stepId} step={s} catalog={catalog} vars={stepVars} onMove={(d) => move(i, d)}
            onChange={(x) => set(draft.actions.map((y, j) => (j === i ? x : y)))} onRemove={() => set(draft.actions.filter((_, j) => j !== i))} />
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={t('builder.stepType')} className={`${inputClass} !w-auto`} value={kind} onChange={(e) => setKind(e.target.value as StepType)}>{STEP_TYPES.map((x) => <option key={x} value={x}>{t(`action.type.${x}`)}</option>)}</select>
          <Button disabled={draft.actions.length >= 20} onClick={() => set([...draft.actions, newStep(kind, next())])}>{t('builder.addStep')}</Button>
        </div>
      </div>
    </HudPanel>
  );
}

// ── Éditeur complet ─────────────────────────────────────────────────────────────────────────────────
export default function Builder({ rule, catalog, onSaved }: { rule: Rule | null; catalog: Catalog; onSaved: (r: Rule, hookPath?: string) => void }) {
  const { t } = useTranslation('mod:automation-engine');
  const [draft, setDraft] = useState<RuleDraft>(() => (rule ? { ...emptyDraft(), ...rule } : emptyDraft()));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const patch = (p: Partial<RuleDraft>) => setDraft((d) => ({ ...d, ...p }));
  const sample = catalog.events.find((e) => e.type === draft.trigger.eventType)?.sample;
  const vars: Variable[] = [
    { value: '{{trigger.instanceId}}', label: t('builder.var.instance') }, { value: '{{trigger.eventType}}', label: t('builder.var.event') },
    { value: '{{trigger.severity}}', label: t('builder.var.severity') }, { value: '{{now}}', label: t('builder.var.now') },
    ...flatten(sample).map((f) => ({ value: `{{trigger.payload.${f}}}`, label: `payload.${f}` })),
  ];
  const save = async () => {
    setBusy(true); setFailure(null);
    try {
      const body = { ...draft, id: undefined };
      const r = rule ? await put<{ rule: Rule }>(`/rules/${rule.id}`, body) : await post<{ rule: Rule; hookPath?: string }>('/rules', body);
      onSaved(r.rule, (r as { hookPath?: string }).hookPath);
    } catch (e) { setFailure(toFailure(e)); } finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-0" data-testid="builder">
      <HudPanel title={t('builder.general')}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t('builder.name')}><input className={inputClass} value={draft.name} maxLength={100} onChange={(e) => patch({ name: e.target.value })} /></Field>
          <Field label={t('builder.category')}><select className={inputClass} value={draft.category} onChange={(e) => patch({ category: e.target.value })}>{CATEGORIES.map((c) => <option key={c} value={c}>{t(`category.${c}`)}</option>)}</select></Field>
          <Field label={t('builder.tags')}><input className={inputClass} value={draft.tags.join(', ')} onChange={(e) => patch({ tags: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /></Field>
          <div className="sm:col-span-3"><Field label={t('builder.description')}><input className={inputClass} value={draft.description} maxLength={500} onChange={(e) => patch({ description: e.target.value })} /></Field></div>
          <Field label={t('builder.cooldownSec')}><input type="number" min={0} className={inputClass} value={draft.cooldownSec} onChange={(e) => patch({ cooldownSec: Number(e.target.value) })} /></Field>
          <Field label={t('builder.maxPerHour')}><input type="number" min={1} className={inputClass} value={draft.maxExecutionsPerHour} onChange={(e) => patch({ maxExecutionsPerHour: Number(e.target.value) })} /></Field>
          <Field label={t('builder.depthLimit')}><input type="number" min={0} max={10} className={inputClass} value={draft.executionDepthLimit} onChange={(e) => patch({ executionDepthLimit: Number(e.target.value) })} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.pinned} onChange={(e) => patch({ pinned: e.target.checked })} />{t('builder.pinned')}</label>
        </div>
      </HudPanel>
      <Connector />
      <TriggerBlock draft={draft} catalog={catalog} set={(trigger) => patch({ trigger })} />
      <Connector />
      <ConditionsBlock draft={draft} catalog={catalog} set={(conditions) => patch({ conditions })} />
      <Connector />
      <ActionsBlock draft={draft} catalog={catalog} vars={vars} set={(actions) => patch({ actions })} />
      {failure && (
        <div role="alert" className="mt-3 rounded border border-hud-danger p-2 text-sm text-hud-danger">
          <p>{t(`errors.${failure.code}`, { defaultValue: t('errors.generic') })}</p>
          <ul className="mt-1 list-disc pl-5 text-xs">{failure.details.map((d) => { const { path, code } = parseDetail(d); return <li key={d}>{path} — {t(`errors.${code}`, { defaultValue: code })}</li>; })}</ul>
        </div>
      )}
      <div className="mt-3"><Button variant="primary" disabled={busy || !draft.name.trim()} onClick={() => void save()}>{t('common.save')}</Button></div>
    </div>
  );
}
