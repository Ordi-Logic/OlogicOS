import { useEffect } from 'react';
import { inputClass } from '@ologicos/sdk';
import { errCode, useLxcOptions, type LxcBody, type Recipe } from './api';
import { Alert, Field, useErrText, useT } from './common';

export interface LxcForm { node: string; ostemplate: string; storage: string; bridge: string; password: string; cores: number; memory: number; diskGiB: number; vlan: string; ip: string; gw: string }
export const initialLxc = (r: Recipe): LxcForm => ({ node: '', ostemplate: '', storage: '', bridge: '', password: '', vlan: '', ip: '', gw: '', cores: r.lxc?.cores ?? 2, memory: r.lxc?.memoryMiB ?? 2048, diskGiB: r.lxc?.diskGiB ?? 8 });
export const lxcReady = (f: LxcForm) => !!(f.node && f.ostemplate && f.storage && f.bridge) && f.password.length >= 8;
export function lxcBody({ vlan, ip, gw, ...f }: LxcForm): LxcBody {
  return { ...f, ...(vlan ? { vlan: Number(vlan) } : {}), ...(ip.trim() ? { ip: ip.trim(), ...(gw.trim() ? { gw: gw.trim() } : {}) } : {}) };
}

/** Ressources du conteneur LXC à créer, proposées à partir de ce que le serveur Proxmox annonce. */
export function LxcFields({ instanceId, value, onChange }: { instanceId: string; value: LxcForm; onChange: (v: LxcForm) => void }) {
  const { t } = useT(); const errText = useErrText();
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
  const select = (k: 'node' | 'ostemplate' | 'storage' | 'bridge', list: string[]) => <Field label={t(`lxc.${k}`)}><select required className={inputClass} value={value[k]} onChange={(e) => set(k, e.target.value)}>{list.map((x) => <option key={x} value={x}>{x}</option>)}</select></Field>;
  const num = (k: 'cores' | 'memory' | 'diskGiB', min: number) => <Field label={t(`lxc.${k}`)}><input type="number" required min={min} className={inputClass} value={value[k]} onChange={(e) => set(k, Number(e.target.value))} /></Field>;
  const txt = (k: 'vlan' | 'ip' | 'gw', hint?: string) => <Field label={t(`lxc.${k}`)} hint={hint}><input className={inputClass} value={value[k]} onChange={(e) => set(k, e.target.value)} /></Field>;

  if (q.isError) return <Alert>{errText(errCode(q.error))}</Alert>;
  if (!o) return <p className="text-xs text-hud-muted">{t('lxc.loading')}</p>;
  return (
    <fieldset data-testid="deploy-lxc" className="flex flex-col gap-3 rounded-md border border-hud-border bg-hud-bg/40 p-2">
      <legend className="px-1 text-xs font-medium">{t('lxc.title')}</legend>
      {select('node', o.nodes)}
      {o.templates.length === 0 ? <Alert tone="warn">{t('lxc.noTemplate')}</Alert> : select('ostemplate', o.templates)}
      {select('storage', o.storages.rootdir.map((s) => s.storage))}
      {select('bridge', o.bridges)}
      <div className="grid grid-cols-3 gap-2">{num('cores', 1)}{num('memory', 128)}{num('diskGiB', 1)}</div>
      {txt('ip', t('lxc.ipHint'))}
      {value.ip.trim() && txt('gw')}
      {txt('vlan')}
      <Field label={t('lxc.password')} hint={t('lxc.passwordHint')}><input type="password" required minLength={8} maxLength={128} autoComplete="new-password" className={inputClass} value={value.password} onChange={(e) => set('password', e.target.value)} /></Field>
    </fieldset>
  );
}
