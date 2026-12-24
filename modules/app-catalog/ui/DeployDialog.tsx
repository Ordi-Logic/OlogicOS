import { useState } from 'react';
import { Button, inputClass, Modal, tm, useAuthRole, useModules, useOpenInstanceCreator, useOpenWorkspace } from '@ologicos/sdk';
import { errCode, methodsFor, paramsFor, text, useActions, useApp, useTargets, type AppDetail, type Method, type Param, type TargetKind, type Value } from './api';
import { Alert, Check, Field, useErrText, useT } from './common';
import { initialLxc, lxcBody, LxcFields, lxcReady } from './LxcFields';
import { Progress } from './Progress';

/** Clé `federation` du manifeste qui fait d'une instance une machine de déploiement. */
const PROVIDER: Record<TargetKind, string> = { docker: 'docker', ssh: 'ssh', lxc: 'hostProvision', windows: 'windowsExec' };

function NoTarget({ app }: { app: AppDetail }) {
  const { t } = useT();
  const { data: modules = [] } = useModules();
  const admin = useAuthRole(['admin']); const create = useOpenInstanceCreator();
  const kinds = (Object.keys(PROVIDER) as TargetKind[]).filter((k) => methodsFor(k, app.methods).length);
  const hosts = modules.filter((m) => m.status === 'loaded' && !m.hidden && kinds.some((k) => {
    const f = m.manifest?.federation?.[PROVIDER[k]] as { osType?: string } | boolean | undefined;
    return !!f && (k !== 'ssh' || (typeof f === 'object' && f.osType === 'linux')); // un commutateur se gère aussi en SSH, sans rien héberger
  }));
  return (
    <div data-testid="deploy-no-target" className="flex flex-col gap-2 rounded-md border border-hud-warn/60 bg-hud-warn/10 p-2 text-xs">
      <p className="text-hud-warn">{t('deploy.noTarget', { list: kinds.map((k) => t(`kind.${k}`)).join(', ') })}</p>
      {admin && hosts.length > 0 && <div className="flex flex-wrap gap-2">{hosts.map((m) => <Button key={m.id} onClick={() => create(m.id)}>{t('deploy.addHost', { module: tm(m.id, m.manifest?.name, m.id) })}</Button>)}</div>}
    </div>
  );
}

function Form({ app, onStarted, onClose }: { app: AppDetail; onStarted: (id: string) => void; onClose: () => void }) {
  const { t, i18n } = useT(); const errText = useErrText(); const lng = i18n.language;
  const targets = useTargets(app.id); const { deploy } = useActions();
  const { data: modules = [] } = useModules(); const openWorkspace = useOpenWorkspace(); const admin = useAuthRole(['admin']);
  const all = app.recipe.params ?? [];
  const [name, setName] = useState('');
  const [sel, setSel] = useState('');
  const [method, setMethod] = useState<Method | null>(null);
  const [values, setValues] = useState<Record<string, Value>>(() => Object.fromEntries(all.filter((p) => p.default !== undefined).map((p) => [p.key, p.default!])));
  const [lxc, setLxc] = useState(() => initialLxc(app.recipe));
  const canManage = app.manageable && app.moduleAllowed;
  const [manage, setManage] = useState(canManage);
  const [priv, setPriv] = useState(false);
  const [ok, setOk] = useState(false);
  const items = targets.data ?? [];
  const target = items.find((x) => `${x.kind}:${x.instanceId}` === sel);
  const choices = target ? methodsFor(target.kind, app.methods) : [];
  const chosen = method && choices.includes(method) ? method : choices[0];
  const params = chosen ? paramsFor(app.recipe, chosen) : all;
  const consents = params.every((p) => !p.consent || values[p.key] === true);
  const socket = chosen === 'compose' && app.requiresDockerSocket;
  const set = (p: Param, v: Value) => setValues((s) => ({ ...s, [p.key]: v }));
  const catalog = modules.find((m) => m.id === 'module-catalog' && m.status === 'loaded' && !m.hidden);

  const field = (p: Param) => {
    const label = text(p.label, lng);
    if (p.consent) return <Check key={p.key} label={text(p.consent, lng)} checked={values[p.key] === true} onChange={(v) => set(p, v)} />;
    if (p.type === 'boolean') return <Check key={p.key} label={label} checked={values[p.key] === true} onChange={(v) => set(p, v)} />;
    if (p.type === 'select') return <Field key={p.key} label={label}><select className={inputClass} value={String(values[p.key] ?? '')} onChange={(e) => set(p, e.target.value)}>{values[p.key] === undefined && <option value="" />}{(p.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}</select></Field>;
    return <Field key={p.key} label={label}><input className={inputClass} required={p.required} type={p.type === 'number' ? 'number' : 'text'} min={p.min} max={p.max} value={String(values[p.key] ?? '')} onChange={(e) => set(p, p.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)} /></Field>;
  };

  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => {
      e.preventDefault();
      if (!target || !chosen) return;
      const used = Object.fromEntries(params.filter((p) => values[p.key] !== undefined && values[p.key] !== '').map((p) => [p.key, values[p.key]!]));
      deploy.mutate({
        recipeId: app.id, rev: app.rev, name: name.trim(), confirm: true, method: chosen, params: used, createInstance: canManage && manage, ...(canManage && manage ? { visibility: priv ? 'private' : 'shared' } : {}),
        ...(target.kind === 'lxc' ? { lxc: lxcBody(lxc) } : {}), target: { kind: target.kind, instanceId: target.instanceId },
      }, { onSuccess: (r) => onStarted(r.deploymentId) });
    }}>
      <p className="text-xs text-hud-muted">{text(app.description, lng)}</p>
      <Field label={t('deploy.name')}><input required maxLength={80} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      {targets.isError ? <Alert>{errText(errCode(targets.error))}</Alert> : targets.isSuccess && items.length === 0 ? <NoTarget app={app} /> : (
        <Field label={t('deploy.target')}>
          <select required className={inputClass} value={sel} onChange={(e) => { setSel(e.target.value); setMethod(null); setLxc(initialLxc(app.recipe)); }}>
            <option value="" />
            {(['docker', 'ssh', 'lxc', 'windows'] as TargetKind[]).filter((k) => items.some((x) => x.kind === k)).map((k) => (
              <optgroup key={k} label={t(`kind.${k}`)}>{items.filter((x) => x.kind === k).map((x) => <option key={x.instanceId} value={`${k}:${x.instanceId}`}>{x.name}{x.host ? ` — ${x.host}` : ''}</option>)}</optgroup>
            ))}
          </select>
        </Field>
      )}
      {choices.length > 1 && <Field label={t('deploy.method')} hint={t(`methodHint.${chosen}`)}><select className={inputClass} value={chosen} onChange={(e) => setMethod(e.target.value as Method)}>{choices.map((m) => <option key={m} value={m}>{t(`method.${m}`)}</option>)}</select></Field>}
      {target && choices.length === 1 && <p className="text-xs text-hud-muted">{t(`methodHint.${chosen}`)}</p>}
      {target?.kind === 'lxc' && <LxcFields key={target.instanceId} instanceId={target.instanceId} value={lxc} onChange={setLxc} />}
      {params.map(field)}
      {socket && <Alert tone="warn">{t('deploy.socket')}</Alert>}

      <section className="flex flex-col gap-2 rounded-md border border-hud-border bg-hud-bg/40 p-2">
        {app.moduleId || canManage
          ? <Check label={t('deploy.manage')} checked={canManage && manage} disabled={!canManage} onChange={setManage}
            hint={t(canManage ? (manage ? 'deploy.manageOn' : 'deploy.manageOff') : !app.moduleLoaded ? 'deploy.moduleMissing' : !app.moduleAllowed ? 'deploy.moduleForbidden' : 'deploy.noInstanceMap')} />
          : <p className="text-xs text-hud-muted">{t('deploy.unmanaged')}</p>}
        {app.moduleId && !app.moduleLoaded && admin && catalog && <Button className="self-start" onClick={() => openWorkspace('module-catalog', { w: 1000, h: 700 })}>{t('deploy.installModule')}</Button>}
        {canManage && manage && <Check label={t('deploy.private')} checked={priv} onChange={setPriv} />}
      </section>

      <Check label={t('deploy.confirm', { target: target?.name ?? '…' })} checked={ok} onChange={setOk} />
      {deploy.isError && <Alert>{errText(errCode(deploy.error))}</Alert>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={deploy.isPending || !name.trim() || !chosen || !ok || !consents || (target?.kind === 'lxc' && !lxcReady(lxc))}>{t('deploy.start')}</Button>
      </div>
    </form>
  );
}

export function DeployDialog({ recipeId, title, onClose }: { recipeId: string; title: string; onClose: () => void }) {
  const { t } = useT(); const errText = useErrText();
  const [id, setId] = useState<string | null>(null);
  const q = useApp(id ? null : recipeId);
  return (
    <Modal wide={!!id} title={t(id ? 'progress.titleOf' : 'deploy.title', { app: title })} onClose={onClose}>
      {id ? <Progress id={id} onClose={onClose} /> : q.isError ? <Alert>{errText(errCode(q.error))}</Alert> : q.data ? <Form app={q.data} onStarted={setId} onClose={onClose} /> : <p className="text-sm text-hud-muted">{t('loading')}</p>}
    </Modal>
  );
}
