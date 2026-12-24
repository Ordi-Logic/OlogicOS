import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../auth/session';
import { inputClass } from './ui';
import { Field, Notice } from '../apps/system/shared';
import { useLxcOptions, type DeployRecipe, type LxcBody } from '../apps/instanceDeployApi';

export interface LxcForm { node: string; ostemplate: string; storage: string; bridge: string; password: string; cores: number; memory: number; diskGiB: number; vlan: string; ip: string; gw: string }

export const initialLxc = (recipe: DeployRecipe): LxcForm => ({
  node: '', ostemplate: '', storage: '', bridge: '', password: '', vlan: '', ip: '', gw: '',
  cores: recipe.lxc?.cores ?? 2, memory: recipe.lxc?.memoryMiB ?? 2048, diskGiB: recipe.lxc?.diskGiB ?? 8,
});
export const lxcReady = (f: LxcForm) => !!(f.node && f.ostemplate && f.storage && f.bridge) && f.password.length >= 8;
export function lxcBody({ vlan, ip, gw, ...f }: LxcForm): LxcBody {
  return { ...f, ...(vlan ? { vlan: Number(vlan) } : {}), ...(ip.trim() ? { ip: ip.trim(), ...(gw.trim() ? { gw: gw.trim() } : {}) } : {}) };
}

/** Ressources du conteneur LXC à créer, proposées à partir de ce que le serveur Proxmox annonce. */
export function DeployLxcFields({ instanceId, value, onChange, errText }: { instanceId: string; value: LxcForm; onChange: (v: LxcForm) => void; errText: (code: string) => string }) {
  const { t } = useTranslation();
  const q = useLxcOptions(instanceId, value.node);
  const o = q.data;

  // Présélection du premier choix de chaque liste (et remise à zéro de ce qui n'existe pas sur le nœud choisi).
  useEffect(() => {
    if (!o) return;
    const pick = (current: string, list: string[]) => (list.includes(current) ? current : list[0] ?? '');
    const next = { ...value, node: o.node, ostemplate: pick(value.ostemplate, o.templates), storage: pick(value.storage, o.storages.rootdir.map((s) => s.storage)), bridge: pick(value.bridge, o.bridges) };
    if (next.node !== value.node || next.ostemplate !== value.ostemplate || next.storage !== value.storage || next.bridge !== value.bridge) onChange(next);
  }, [o]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = <K extends keyof LxcForm>(k: K, v: LxcForm[K]) => onChange({ ...value, [k]: v });
  const select = (k: 'node' | 'ostemplate' | 'storage' | 'bridge', label: string, list: string[]) => (
    <Field label={t(`instances.deploy.lxc.${label}`)}>
      <select required className={inputClass} value={value[k]} onChange={(e) => set(k, e.target.value)}>{list.map((x) => <option key={x} value={x}>{x}</option>)}</select>
    </Field>
  );
  const num = (k: 'cores' | 'memory' | 'diskGiB', label: string, min: number) => (
    <Field label={t(`instances.deploy.lxc.${label}`)}><input type="number" required min={min} className={inputClass} value={value[k]} onChange={(e) => set(k, Number(e.target.value))} /></Field>
  );
  const text = (k: 'vlan' | 'ip' | 'gw', hint?: string) => (
    <Field label={t(`instances.deploy.lxc.${k}`)} hint={hint}><input className={inputClass} value={value[k]} onChange={(e) => set(k, e.target.value)} /></Field>
  );

  if (q.isError) return <Notice kind="error">{errText(q.error instanceof ApiError ? (q.error.code ?? q.error.message) : 'generic')}</Notice>;
  if (!o) return <p className="text-xs text-hud-muted">{t('instances.deploy.lxc.loading')}</p>;
  return (
    <fieldset data-testid="instance-deploy-lxc" className="flex flex-col gap-3 rounded-md border border-hud-border bg-hud-bg/40 p-2">
      <legend className="px-1 text-xs font-medium">{t('instances.deploy.lxc.title')}</legend>
      {select('node', 'node', o.nodes)}
      {o.templates.length === 0 ? <p className="text-xs text-hud-warn">{t('instances.deploy.lxc.noTemplate')}</p> : select('ostemplate', 'template', o.templates)}
      {select('storage', 'storage', o.storages.rootdir.map((s) => s.storage))}
      {select('bridge', 'bridge', o.bridges)}
      <div className="grid grid-cols-3 gap-2">{num('cores', 'cores', 1)}{num('memory', 'memory', 128)}{num('diskGiB', 'disk', 1)}</div>
      {text('ip', t('instances.deploy.lxc.ipHint'))}
      {value.ip.trim() && text('gw')}
      {text('vlan')}
      <Field label={t('instances.deploy.lxc.password')} hint={t('instances.deploy.lxc.passwordHint')}>
        <input type="password" required minLength={8} maxLength={128} autoComplete="new-password" className={inputClass} value={value.password} onChange={(e) => set('password', e.target.value)} />
      </Field>
    </fieldset>
  );
}
