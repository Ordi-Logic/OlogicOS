import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { base, errText, post, useAction, type Net } from '../useDocker';
import ListEditor from './ListEditor';
import { useState } from 'react';

export interface PortRow { hostPort: string; containerPort: string; protocol: 'tcp' | 'udp'; hostIp: string }
export interface VolRow { source: string; target: string; readOnly: boolean }
export interface EnvFormRow { key: string; value: string; isSecret: boolean }
export interface ContainerState { name: string; image: string; pullPolicy: 'always' | 'if-not-present'; restartPolicy: string; networkMode: string; ports: PortRow[]; volumes: VolRow[]; env: EnvFormRow[]; memoryLimitMb: string; cpuLimit: string; autoStart: boolean }
export const EMPTY_CONTAINER: ContainerState = { name: '', image: '', pullPolicy: 'always', restartPolicy: 'unless-stopped', networkMode: '', ports: [], volumes: [], env: [], memoryLimitMb: '', cpuLimit: '', autoStart: true };

/** Port seul → nombre ; plage « 50000-50100 » → texte (dépliée côté serveur). */
const portSpec = (v: string) => (/^\s*\d+\s*$/.test(v) ? Number(v) : v.replace(/\s+/g, ''));

/** Corps de la requête de déploiement (champs vides omis). */
export function toBody(s: ContainerState) {
  return {
    name: s.name.trim(), image: s.image.trim(), pullPolicy: s.pullPolicy, restartPolicy: s.restartPolicy, autoStart: s.autoStart,
    ...(s.networkMode ? { networkMode: s.networkMode } : {}),
    ports: s.ports.filter((p) => p.hostPort && p.containerPort).map((p) => ({ hostPort: portSpec(p.hostPort), containerPort: portSpec(p.containerPort), protocol: p.protocol, ...(p.hostIp ? { hostIp: p.hostIp } : {}) })),
    volumes: s.volumes.filter((v) => v.source && v.target).map((v) => ({ source: v.source, target: v.target, readOnly: v.readOnly })),
    env: s.env.filter((e) => e.key).map((e) => ({ key: e.key, value: e.value, isSecret: e.isSecret })),
    ...(s.memoryLimitMb ? { memoryLimitMb: Number(s.memoryLimitMb) } : {}), ...(s.cpuLimit ? { cpuLimit: Number(s.cpuLimit) } : {}),
  };
}

export default function ContainerForm({ instanceId, value, onChange, networks, busy, error, editing = false, onDeploy }: { editing?: boolean; instanceId: string; value: ContainerState; onChange: (s: ContainerState) => void; networks: Net[]; busy: boolean; error: string | null; onDeploy: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const set = (p: Partial<ContainerState>) => onChange({ ...value, ...p });
  const check = useAction(); const [tag, setTag] = useState<string | null>(null);
  const verify = () => void check.run(() => post<{ status: string }>(`${base(instanceId)}/images/check`, { image: value.image.trim() })).then((r) => setTag(r?.status ?? null));
  const f = `${inputClass} min-w-0 flex-1`;
  return (
    <form className="flex flex-col gap-3 text-sm" onSubmit={(e) => { e.preventDefault(); onDeploy(); }} data-testid="dm-deploy-container">
      <div className="flex gap-2">
        <label className="flex flex-1 flex-col gap-1">{t('deploy.image')}
          <input className={inputClass} data-testid="dm-dc-image" value={value.image} placeholder="nginx:alpine" onChange={(e) => { set({ image: e.target.value }); setTag(null); }} /></label>
        <Button type="button" className="self-end" data-testid="dm-dc-check" disabled={!value.image.trim() || check.busy} onClick={verify}>{t('deploy.checkTag')}</Button>
      </div>
      {(tag || check.error) && <p role="status" className={`text-xs ${check.error ? 'text-hud-danger' : tag === 'local' ? 'text-hud-ok' : 'text-hud-warn'}`}>{check.error ? errText(t, check.error) : t(`deploy.tag_${tag}`)}</p>}
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1">{t('deploy.name')}<input className={inputClass} data-testid="dm-dc-name" value={value.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <label className="flex flex-col gap-1">{t('deploy.restart')}
          <select className={inputClass} value={value.restartPolicy} onChange={(e) => set({ restartPolicy: e.target.value })}>
            {['unless-stopped', 'always', 'on-failure', 'no'].map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
        <label className="flex flex-col gap-1">{t('deploy.network')}
          <select className={inputClass} data-testid="dm-dc-network" value={value.networkMode} onChange={(e) => set({ networkMode: e.target.value })}>
            <option value="">{t('deploy.networkDefault')}</option>{value.networkMode && !networks.some((n) => n.name === value.networkMode) && <option value={value.networkMode}>{value.networkMode}</option>}{networks.map((n) => <option key={n.id} value={n.name}>{n.name}</option>)}</select></label>
        <label className="flex flex-col gap-1">{t('deploy.pullPolicy')}
          <select className={inputClass} value={value.pullPolicy} onChange={(e) => set({ pullPolicy: e.target.value as ContainerState['pullPolicy'] })}>
            <option value="always">{t('deploy.pullAlways')}</option><option value="if-not-present">{t('deploy.pullIfMissing')}</option></select></label>
      </div>
      <ListEditor testId="dm-dc-ports" label={t('deploy.ports')} rows={value.ports} onChange={(ports) => set({ ports })} blank={{ hostPort: '', containerPort: '', protocol: 'tcp' as const, hostIp: '' }}
        render={(r, s) => (<>
          <input className={f} aria-label={t('deploy.hostPort')} placeholder={t('deploy.hostPort')} value={r.hostPort} onChange={(e) => s({ hostPort: e.target.value })} />
          <input className={f} aria-label={t('deploy.containerPort')} placeholder={t('deploy.containerPort')} value={r.containerPort} onChange={(e) => s({ containerPort: e.target.value })} />
          <select className={`${inputClass.replace('w-full', 'w-20')} shrink-0`} aria-label={t('deploy.protocol')} value={r.protocol} onChange={(e) => s({ protocol: e.target.value as 'tcp' | 'udp' })}><option>tcp</option><option>udp</option></select></>)} />
      <ListEditor testId="dm-dc-volumes" label={t('deploy.volumes')} rows={value.volumes} onChange={(volumes) => set({ volumes })} blank={{ source: '', target: '', readOnly: false }}
        render={(r, s) => (<>
          <input className={f} aria-label={t('deploy.volSource')} placeholder={t('deploy.volSource')} value={r.source} onChange={(e) => s({ source: e.target.value })} />
          <input className={f} aria-label={t('deploy.volTarget')} placeholder={t('deploy.volTarget')} value={r.target} onChange={(e) => s({ target: e.target.value })} />
          <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={r.readOnly} onChange={(e) => s({ readOnly: e.target.checked })} />{t('deploy.ro')}</label></>)} />
      <ListEditor testId="dm-dc-env" label={t('deploy.env')} rows={value.env} onChange={(env) => set({ env })} blank={{ key: '', value: '', isSecret: false }}
        render={(r, s) => (<>
          <input className={f} aria-label={t('deploy.envKey')} placeholder={t('deploy.envKey')} value={r.key} onChange={(e) => s({ key: e.target.value })} />
          <input className={f} aria-label={t('deploy.envValue')} placeholder={t('deploy.envValue')} type={r.isSecret ? 'password' : 'text'} autoComplete="off" value={r.value} onChange={(e) => s({ value: e.target.value })} />
          <label className="flex items-center gap-1 text-xs" title={t('deploy.secretHint')}><input type="checkbox" aria-label={t('deploy.secret')} checked={r.isSecret} onChange={(e) => s({ isSecret: e.target.checked })} />🔒</label></>)} />
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1">{t('deploy.memLimit')}<input className={inputClass} inputMode="numeric" value={value.memoryLimitMb} onChange={(e) => set({ memoryLimitMb: e.target.value })} /></label>
        <label className="flex flex-col gap-1">{t('deploy.cpuLimit')}<input className={inputClass} inputMode="decimal" value={value.cpuLimit} onChange={(e) => set({ cpuLimit: e.target.value })} /></label>
      </div>
      {!editing && <label className="flex items-center gap-2"><input type="checkbox" checked={value.autoStart} onChange={(e) => set({ autoStart: e.target.checked })} />{t('deploy.autoStart')}</label>}
      {error && <p role="alert" className="text-hud-danger" data-testid="dm-dc-error">{errText(t, error)}</p>}
      <Button type="submit" data-testid="dm-dc-submit" disabled={busy || !value.name.trim() || !value.image.trim()}>{editing ? t('edit.submit') : t('deploy.submit')}</Button>
    </form>
  );
}
