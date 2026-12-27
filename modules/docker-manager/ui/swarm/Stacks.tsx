import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { errText, post, useAction } from '../useDocker';
import { TypeConfirm, badge, row } from './common';
import { parseEnv } from './Services';
import { sbase, useSwarmList, type SwarmStack } from './useSwarm';

interface Plan { ok: boolean; project: string; services: { name: string; image: string; mode: string; replicas: number }[]; networks: string[]; volumes: string[] }
interface Deployed { ok: boolean; project: string; services: { name: string; action: string; ok: boolean; code?: string }[]; orphans: string[] }

export default function Stacks({ instanceId, canAct, onChanged }: { instanceId: string; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const { items, error, reload } = useSwarmList<SwarmStack>(instanceId, 'stacks', 'stacks');
  const act = useAction();
  const [name, setName] = useState('');
  const [yaml, setYaml] = useState('');
  const [envText, setEnvText] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [res, setRes] = useState<Deployed | null>(null);
  const [del, setDel] = useState<SwarmStack | null>(null);
  const env = parseEnv(envText);
  const body = () => ({ stackName: name.trim(), composeYaml: yaml, envVars: env ?? [] });
  const valid = !!name.trim() && !!yaml.trim() && env !== null;
  const validate = () => void act.run(() => post<Plan>(`${sbase(instanceId)}/stacks/validate`, body())).then((r) => { if (r) { setPlan(r); setRes(null); } });
  const deploy = () => void act.run(() => post<Deployed>(`${sbase(instanceId)}/stacks/deploy`, body())).then((r) => { if (r) { setRes(r); void reload(); onChanged(); } });
  return (
    <div className="flex flex-col gap-3" data-testid="sw-stacks">
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      <ul className="flex flex-col gap-1.5">
        {items.length === 0 && !error && <li className="text-sm text-hud-muted">{t('swarm.none')}</li>}
        {items.map((s) => (
          <li key={s.name} data-testid="sw-stack" className={row}>
            <span className="font-medium text-hud-primary">{s.name}</span>
            <span className="text-xs text-hud-muted">{t('swarm.stack.services', { count: s.services })}</span>
            {s.degraded > 0 && <span className={`${badge} text-hud-warn`}>{t('swarm.servicesDegraded', { count: s.degraded })}</span>}
            <Button className="ml-auto px-2 py-0.5 text-xs" variant="danger" data-testid="sw-stack-remove" disabled={!canAct} onClick={() => { act.clear(); setDel(s); }}>{t('actions.remove')}</Button>
          </li>))}
      </ul>
      <fieldset className="flex flex-col gap-2 rounded border border-hud-border p-3" disabled={!canAct}>
        <legend className="px-1 text-sm text-hud-primary">{t('swarm.stack.deploy')}</legend>
        <label className="flex flex-col gap-1 text-sm">{t('swarm.stack.name')}<input data-testid="sw-stack-name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} autoComplete="off" /></label>
        <label className="flex flex-col gap-1 text-sm">{t('swarm.stack.compose')}<textarea data-testid="sw-stack-yaml" rows={8} value={yaml} onChange={(e) => { setYaml(e.target.value); setPlan(null); }} className={`${inputClass} font-mono`} spellCheck={false} /></label>
        <label className="flex flex-col gap-1 text-sm">{t('swarm.stack.env')}<textarea rows={2} value={envText} onChange={(e) => setEnvText(e.target.value)} placeholder="KEY=value" className={`${inputClass} font-mono`} />{env === null && <span role="alert" className="text-xs text-hud-danger">{t('swarm.service.invalidEnv')}</span>}</label>
        {act.error && !del && <p role="alert" className="text-sm text-hud-danger">{errText(t, act.error)}</p>}
        {plan && (
          <ul data-testid="sw-stack-plan" className="text-xs text-hud-muted">
            {(plan.services ?? []).map((s) => <li key={s.name}>{s.name} · {s.image} · {s.mode === 'global' ? t('swarm.service.global') : `×${s.replicas}`}</li>)}
          </ul>)}
        {res && (
          <ul data-testid="sw-stack-result" className="text-xs">
            {(res.services ?? []).map((s) => <li key={s.name} className={s.ok ? 'text-hud-ok' : 'text-hud-danger'}>{s.name} · {t(`swarm.stack.action.${s.action}`, { defaultValue: s.action })}{s.code ? ` · ${errText(t, s.code)}` : ''}</li>)}
            {(res.orphans ?? []).length > 0 && <li className="text-hud-warn">{t('swarm.stack.orphans', { names: (res.orphans ?? []).join(', ') })}</li>}
          </ul>)}
        <div className="flex gap-2">
          <Button data-testid="sw-stack-validate" disabled={!valid || act.busy} onClick={validate}>{t('swarm.stack.validate')}</Button>
          <Button data-testid="sw-stack-deploy" disabled={!valid || act.busy} onClick={deploy}>{t('swarm.stack.deployButton')}</Button>
        </div>
      </fieldset>
      {del && (
        <TypeConfirm title={t('swarm.stack.removeTitle', { name: del.name })} warning={t('swarm.stack.removeWarning')} expected={del.name} confirmLabel={t('actions.remove')} busy={act.busy} error={act.error ? errText(t, act.error) : undefined} onCancel={() => setDel(null)}
          onConfirm={(c) => void act.run(() => post(`${sbase(instanceId)}/stacks/${encodeURIComponent(del.name)}/remove`, { confirm: c }), { success: true }).then((r) => { if (r) { setDel(null); void reload(); onChanged(); } })} />)}
    </div>
  );
}
