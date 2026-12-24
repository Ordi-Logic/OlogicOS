import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../auth/session';
import { Button, inputClass, Modal } from './ui';
import { Field, Notice } from '../apps/system/shared';
import { DeployLxcFields, initialLxc, lxcBody, lxcReady } from './DeployLxcFields';
import { useInstanceDeployActions, useInstanceDeployState, useInstanceDeployTargets, type DeployMethod, type DeployParam, type DeployRecipe } from '../apps/instanceDeployApi';

type Values = Record<string, string | number | boolean>;

/** Déployer un service du module sur un hôte déclaré (Docker ou Linux/SSH) ; l'instance est ajoutée automatiquement à la fin. */
export function DeployInstanceModal({ moduleId, moduleName, recipe, visibility, onClose, onDone }: {
  moduleId: string; moduleName: string; recipe: DeployRecipe; visibility: 'private' | 'shared'; onClose: () => void; onDone: (instanceId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const lang = i18n.language?.startsWith('en') ? 'en' : 'fr';
  const params = recipe.params ?? [];
  const targets = useInstanceDeployTargets(moduleId, true);
  const { start, cleanup } = useInstanceDeployActions();
  const [name, setName] = useState('');
  const [sel, setSel] = useState('');
  const [values, setValues] = useState<Values>(() => Object.fromEntries(params.filter((p) => p.default !== undefined).map((p) => [p.key, p.default as string | number | boolean])));
  const [ok, setOk] = useState(false);
  const [method, setMethod] = useState<DeployMethod | null>(null); // null = défaut de la cible
  const [lxc, setLxc] = useState(() => initialLxc(recipe));
  const [deploymentId, setDeploymentId] = useState<string | null>(null);
  const state = useInstanceDeployState(deploymentId).data;
  const items = targets.data?.items ?? [];
  const target = items.find((x) => `${x.kind}:${x.instanceId}` === sel);
  // Cible Docker = conteneur ; cible Linux (SSH) = conteneur ou installation native si la recette offre les deux.
  const both = !!recipe.docker && !!recipe.native;
  // Dans un LXC neuf, natif par défaut ; sur une machine Linux existante, conteneur par défaut.
  const preferred: DeployMethod = method ?? (target?.kind === 'lxc' ? (recipe.native ? 'native' : 'docker') : recipe.docker ? 'docker' : 'native');
  const effective: DeployMethod = target?.kind === 'docker' ? 'docker' : both ? preferred : recipe.native && !recipe.docker ? 'native' : 'docker';
  const isLxc = target?.kind === 'lxc';

  useEffect(() => {
    if (state?.status === 'completed' && state.instanceId) { void qc.invalidateQueries({ queryKey: ['instances'] }); }
  }, [state?.status, state?.instanceId, qc]);

  const errCode = (e: unknown) => (e instanceof ApiError ? (e.code ?? e.message) : 'generic');
  const errText = (code: string) => t(`instances.deploy.errors.${code}`, { defaultValue: t('instances.deploy.errors.generic') });
  const set = (p: DeployParam, v: string | number | boolean) => setValues((s) => ({ ...s, [p.key]: v }));
  const consentsOk = params.every((p) => !p.consent || values[p.key] === true);

  const field = (p: DeployParam) => {
    const label = p.label[lang];
    if (p.consent) return (
      <label key={p.key} className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5" checked={values[p.key] === true} onChange={(e) => set(p, e.target.checked)} /><span>{p.consent[lang]}</span></label>
    );
    if (p.type === 'boolean') return <label key={p.key} className="flex items-center gap-2 text-xs"><input type="checkbox" checked={values[p.key] === true} onChange={(e) => set(p, e.target.checked)} />{label}</label>;
    if (p.type === 'select') return <Field key={p.key} label={label}><select className={inputClass} value={String(values[p.key] ?? '')} onChange={(e) => set(p, e.target.value)}>{(p.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}</select></Field>;
    return <Field key={p.key} label={label}><input className={inputClass} required={p.required} type={p.type === 'number' ? 'number' : 'text'} min={p.min} max={p.max} value={String(values[p.key] ?? '')} onChange={(e) => set(p, p.type === 'number' ? Number(e.target.value) : e.target.value)} /></Field>;
  };

  if (deploymentId) {
    const done = state?.status === 'completed';
    const failed = state?.status === 'failed';
    return (
      <Modal wide title={t('instances.deploy.progressTitle', { module: moduleName })} onClose={onClose}>
        <p data-testid="instance-deploy-state" className={`mb-2 text-sm ${done ? 'text-hud-ok' : failed ? 'text-hud-danger' : 'text-hud-accent'}`}>
          {failed ? t('instances.deploy.failed', { code: errText(state?.code ?? 'generic') })
            : done ? t(state?.manual ? 'instances.deploy.doneManual' : 'instances.deploy.done')
              : t('instances.deploy.running', { step: t(`instances.deploy.steps.${state?.step ?? 'start'}`, { defaultValue: state?.step ?? '' }), pct: state?.percent ?? 0 })}
        </p>
        {done && state?.manual && <p role="note" data-testid="instance-deploy-manual" className="mb-2 rounded-md border border-hud-warn/60 bg-hud-warn/10 p-2 text-xs text-hud-warn">{state.manual[lang]}</p>}
        {!!state?.log?.length && <pre data-testid="instance-deploy-log" className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md border border-hud-border bg-hud-bg/40 p-2 text-xs">{state.log.join('\n')}</pre>}
        {cleanup.isError && <Notice kind="error">{errText(errCode(cleanup.error))}</Notice>}
        <div className="mt-3 flex justify-end gap-2">
          {failed && state?.cleanable && <Button disabled={cleanup.isPending} onClick={() => cleanup.mutate(deploymentId)}>{t('instances.deploy.cleanup')}</Button>}
          {done && state?.instanceId && <Button variant="primary" onClick={() => onDone(state.instanceId!)}>{t('instances.deploy.open')}</Button>}
          <Button onClick={onClose}>{t('common.close')}</Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={t('instances.deploy.title', { module: moduleName })} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => {
        e.preventDefault();
        if (!target) return;
        start.mutate({ moduleId, name: name.trim(), method: effective, visibility, params: values, confirm: true, ...(isLxc ? { lxc: lxcBody(lxc) } : {}), target: { kind: target.kind, instanceId: target.instanceId } }, { onSuccess: (r) => setDeploymentId(r.deploymentId) });
      }}>
        <p className="text-xs text-hud-muted">{t('instances.deploy.hint')}</p>
        <Field label={t('instances.deploy.name')}><input required maxLength={80} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('instances.deploy.target')}>
          {targets.isSuccess && items.length === 0 ? <p className="text-xs text-hud-warn">{t('instances.deploy.targetNone')}</p> : (
            <select required className={inputClass} value={sel} onChange={(e) => { setSel(e.target.value); setMethod(null); setLxc(initialLxc(recipe)); }}>
              <option value="" />
              {items.map((x) => <option key={`${x.kind}:${x.instanceId}`} value={`${x.kind}:${x.instanceId}`}>{x.name}{x.host ? ` — ${x.host}` : ''} ({t(`instances.deploy.target${x.kind === 'ssh' ? 'Ssh' : x.kind === 'lxc' ? 'Lxc' : 'Docker'}`)})</option>)}
            </select>
          )}
        </Field>
        {(target?.kind === 'ssh' || isLxc) && both && (
          <Field label={t('instances.deploy.method')} hint={t(`instances.deploy.methodHint.${effective}`)}>
            <select className={inputClass} value={effective} onChange={(e) => setMethod(e.target.value as DeployMethod)}>
              <option value="docker">{t('instances.deploy.methodDocker')}</option><option value="native">{t('instances.deploy.methodNative')}</option>
            </select>
          </Field>
        )}
        {effective === 'native' && target?.kind !== 'docker' && !isLxc && recipe.native && (
          <div data-testid="instance-deploy-distros" className="rounded-md border border-hud-border bg-hud-bg/40 p-2 text-xs">
            <p className="mb-1 font-medium">{t('instances.deploy.distros.title')}</p>
            <ul className="list-disc pl-4 text-hud-muted">
              {recipe.native.apt && <li>{t('instances.deploy.distros.apt')}</li>}
              {recipe.native.dnf && <li>{t('instances.deploy.distros.dnf')}</li>}
              {recipe.native.script && <li>{t('instances.deploy.distros.script')}</li>}
            </ul>
          </div>
        )}
        {isLxc && <DeployLxcFields key={target.instanceId} instanceId={target.instanceId} value={lxc} onChange={setLxc} errText={errText} />}
        {params.map(field)}
        <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="mt-0.5" /><span>{t('instances.deploy.confirm')}</span></label>
        {start.isError && <Notice kind="error">{errText(errCode(start.error))}</Notice>}
        <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={start.isPending || !name.trim() || !target || !ok || !consentsOk || (isLxc && !lxcReady(lxc))}>{t('instances.deploy.start')}</Button></div>
      </form>
    </Modal>
  );
}
