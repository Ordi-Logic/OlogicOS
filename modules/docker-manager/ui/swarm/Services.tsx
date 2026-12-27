import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { errText, post, useAction } from '../useDocker';
import { TypeConfirm, badge, row } from './common';
import { sbase, useSwarmList, type SwarmService, type SwarmTask } from './useSwarm';

const PORT = /^(?:(\d{1,5}):)?(\d{1,5})(?:\/(tcp|udp))?$/;
/** "8080:80, 53:53/udp" → ports de service ; null si la saisie est invalide. */
export function parsePorts(s: string) {
  const out: { published?: number; target: number; protocol?: string }[] = [];
  for (const p of s.split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = PORT.exec(p); if (!m) return null;
    out.push({ ...(m[1] ? { published: Number(m[1]) } : {}), target: Number(m[2]), ...(m[3] ? { protocol: m[3] } : {}) });
  }
  return out;
}
/** "KEY=value" par ligne → variables ; null si une clé est invalide. */
export function parseEnv(s: string) {
  const out: { key: string; value: string }[] = [];
  for (const l of s.split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#'))) {
    const i = l.indexOf('='); const key = i < 0 ? l : l.slice(0, i);
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) return null;
    out.push({ key, value: i < 0 ? '' : l.slice(i + 1) });
  }
  return out;
}

function CreateService({ instanceId, onClose, onDone }: { instanceId: string; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const act = useAction();
  const [f, setF] = useState({ name: '', image: '', mode: 'replicated', replicas: '1', ports: '', env: '', networks: '', constraints: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const ports = parsePorts(f.ports); const env = parseEnv(f.env);
  const valid = !!f.name.trim() && !!f.image.trim() && ports !== null && env !== null;
  const submit = () => void act.run(() => post(`${sbase(instanceId)}/services`, {
    name: f.name.trim(), image: f.image.trim(), mode: f.mode, ...(f.mode === 'replicated' ? { replicas: Number(f.replicas) || 0 } : {}), ports: ports ?? [], env: env ?? [],
    networks: f.networks.split(',').map((x) => x.trim()).filter(Boolean), constraints: f.constraints.split('\n').map((x) => x.trim()).filter(Boolean),
  }), { success: true }).then((r) => { if (r) { onDone(); onClose(); } });
  const L = 'flex flex-col gap-1 text-sm';
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-hud-bg/70 p-4" role="presentation" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t('swarm.service.create')} data-testid="sw-create" className="hud-glass flex max-h-full w-full max-w-lg flex-col gap-3 overflow-auto rounded-lg border border-hud-border p-4 shadow-hud-window" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-hud-primary">{t('swarm.service.create')}</h3>
        <label className={L}>{t('swarm.service.name')}<input data-testid="sw-svc-name" value={f.name} onChange={set('name')} className={inputClass} autoComplete="off" /></label>
        <label className={L}>{t('swarm.service.image')}<input data-testid="sw-svc-image" value={f.image} onChange={set('image')} className={inputClass} autoComplete="off" /></label>
        <div className="flex gap-3">
          <label className={`${L} flex-1`}>{t('swarm.service.mode')}<select value={f.mode} onChange={set('mode')} className={inputClass}><option value="replicated">{t('swarm.service.replicated')}</option><option value="global">{t('swarm.service.global')}</option></select></label>
          {f.mode === 'replicated' && <label className={`${L} w-28`}>{t('swarm.service.replicas')}<input data-testid="sw-svc-replicas" type="number" min={0} max={1000} value={f.replicas} onChange={set('replicas')} className={inputClass} /></label>}
        </div>
        <label className={L}>{t('swarm.service.ports')}<input data-testid="sw-svc-ports" value={f.ports} onChange={set('ports')} placeholder="8080:80, 53:53/udp" className={inputClass} autoComplete="off" />{ports === null && <span role="alert" className="text-xs text-hud-danger">{t('swarm.service.invalidPorts')}</span>}</label>
        <label className={L}>{t('swarm.service.env')}<textarea rows={3} value={f.env} onChange={set('env')} placeholder="KEY=value" className={`${inputClass} font-mono`} />{env === null && <span role="alert" className="text-xs text-hud-danger">{t('swarm.service.invalidEnv')}</span>}</label>
        <label className={L}>{t('swarm.service.networks')}<input value={f.networks} onChange={set('networks')} className={inputClass} autoComplete="off" /></label>
        <label className={L}>{t('swarm.service.constraints')}<textarea rows={2} value={f.constraints} onChange={set('constraints')} placeholder="node.role == worker" className={`${inputClass} font-mono`} /></label>
        {act.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, act.error)}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('cancel')}</Button><Button data-testid="sw-svc-submit" disabled={!valid || act.busy} onClick={submit}>{t('swarm.service.createSubmit')}</Button></div>
      </div>
    </div>
  );
}

function Detail({ instanceId, svc, onClose }: { instanceId: string; svc: SwarmService; onClose: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const { items, error } = useSwarmList<SwarmTask>(instanceId, `services/${encodeURIComponent(svc.id)}/tasks`, 'tasks');
  const [logs, setLogs] = useState<string[] | null>(null);
  const act = useAction();
  const loadLogs = () => void act.run(() => apiFetch<{ lines: { stream: string; text: string }[] }>(`${sbase(instanceId)}/services/${encodeURIComponent(svc.id)}/logs?tail=200`)).then((r) => { if (r) setLogs(r.lines.map((l) => l.text)); });
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-hud-bg/70 p-4" role="presentation" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={svc.name} data-testid="sw-detail" className="hud-glass flex max-h-full w-full max-w-2xl flex-col gap-3 overflow-auto rounded-lg border border-hud-border p-4 shadow-hud-window" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-hud-primary">{svc.name}</h3>
        {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
        <ul className="flex flex-col gap-1">
          {items.map((k) => (
            <li key={k.id} data-testid="sw-task" className="flex flex-wrap items-center gap-2 rounded border border-hud-border px-2 py-1 text-xs">
              <span className="tabular-nums">#{k.slot ?? '—'}</span><span className={k.state === 'running' ? 'text-hud-ok' : k.state === 'failed' || k.state === 'rejected' ? 'text-hud-danger' : 'text-hud-warn'}>{k.state}</span>
              <span className="text-hud-muted">{k.message}</span>{k.error && <span className="text-hud-danger">{k.error}</span>}
            </li>))}
        </ul>
        <div><Button data-testid="sw-svc-logs" disabled={act.busy} onClick={loadLogs}>{t('swarm.service.logs')}</Button></div>
        {act.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, act.error)}</p>}
        {logs && <pre data-testid="sw-logs" className="max-h-64 overflow-auto rounded border border-hud-border bg-hud-surface p-2 font-mono text-xs">{logs.length ? logs.join('\n') : t('swarm.service.noLogs')}</pre>}
        <div className="flex justify-end"><Button onClick={onClose}>{t('swarm.close')}</Button></div>
      </div>
    </div>
  );
}

export default function Services({ instanceId, canAct, onChanged }: { instanceId: string; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const { items, error, loading, reload } = useSwarmList<SwarmService>(instanceId, 'services', 'services');
  const act = useAction();
  const [creating, setCreating] = useState(false);
  const [scaling, setScaling] = useState<SwarmService | null>(null);
  const [n, setN] = useState('1');
  const [imaging, setImaging] = useState<SwarmService | null>(null);
  const [image, setImage] = useState('');
  const [del, setDel] = useState<SwarmService | null>(null);
  const [detail, setDetail] = useState<SwarmService | null>(null);
  const done = () => { void reload(); onChanged(); };
  const call = (s: SwarmService, path: string, body?: object, after?: () => void) => void act.run(() => post(`${sbase(instanceId)}/services/${encodeURIComponent(s.id)}/${path}`, body), { success: true }).then((r) => { if (r) { after?.(); done(); } });
  return (
    <div className="flex flex-col gap-2" data-testid="sw-services">
      <div className="flex justify-end"><Button data-testid="sw-svc-new" disabled={!canAct} onClick={() => setCreating(true)}>{t('swarm.service.create')}</Button></div>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {act.error && !scaling && !imaging && !del && <p role="alert" className="text-sm text-hud-danger">{errText(t, act.error)}</p>}
      {!loading && !error && items.length === 0 && <p className="text-sm text-hud-muted">{t('swarm.none')}</p>}
      {items.map((s) => (
        <div key={s.id} data-testid="sw-service" className={row}>
          <button type="button" className="font-medium text-hud-primary hover:underline" onClick={() => setDetail(s)}>{s.name}</button>
          <span className="text-xs text-hud-muted">{s.image}</span>
          <span className={`${badge} ${s.degraded ? 'text-hud-warn' : 'text-hud-ok'}`} data-testid="sw-replicas">{s.running ?? '—'}/{s.desired ?? '—'}{s.mode === 'global' ? ` · ${t('swarm.service.global')}` : ''}</span>
          {s.stack && <span className={`${badge} text-hud-accent`}>{s.stack}</span>}
          {s.updateState && s.updateState !== 'completed' && <span className={`${badge} text-hud-warn`}>{s.updateState}</span>}
          <span className="font-mono text-xs text-hud-muted">{s.ports.filter((p) => p.published).map((p) => `${p.published}→${p.target}`).join(' ')}</span>
          <span className="ml-auto flex flex-wrap gap-1">
            {s.mode === 'replicated' && <Button className="px-2 py-0.5 text-xs" data-testid="sw-svc-scale" disabled={!canAct} onClick={() => { act.clear(); setN(String(s.replicas ?? 1)); setScaling(s); }}>{t('swarm.service.scale')}</Button>}
            <Button className="px-2 py-0.5 text-xs" data-testid="sw-svc-image-btn" disabled={!canAct} onClick={() => { act.clear(); setImage(s.image); setImaging(s); }}>{t('swarm.service.updateImage')}</Button>
            <Button className="px-2 py-0.5 text-xs" data-testid="sw-svc-restart" disabled={!canAct || act.busy} onClick={() => call(s, 'restart')}>{t('swarm.service.restart')}</Button>
            <Button className="px-2 py-0.5 text-xs" data-testid="sw-svc-rollback" disabled={!canAct || act.busy || !s.rollbackable} onClick={() => call(s, 'rollback')}>{t('swarm.service.rollback')}</Button>
            <Button className="px-2 py-0.5 text-xs" variant="danger" data-testid="sw-svc-remove" disabled={!canAct} onClick={() => { act.clear(); setDel(s); }}>{t('actions.remove')}</Button>
          </span>
        </div>))}
      {creating && <CreateService instanceId={instanceId} onClose={() => setCreating(false)} onDone={done} />}
      {detail && <Detail instanceId={instanceId} svc={detail} onClose={() => setDetail(null)} />}
      {scaling && (
        <ConfirmDialog title={t('swarm.service.scaleTitle', { name: scaling.name })} confirmLabel={t('swarm.service.scale')} busy={act.busy} error={act.error ? errText(t, act.error) : undefined} onCancel={() => setScaling(null)}
          onConfirm={() => call(scaling, 'scale', { replicas: Number(n) }, () => setScaling(null))}>
          <label className="mb-3 flex flex-col gap-1 text-sm">{t('swarm.service.replicas')}<input data-testid="sw-scale-input" type="number" min={0} max={1000} value={n} onChange={(e) => setN(e.target.value)} className={inputClass} /></label>
        </ConfirmDialog>)}
      {imaging && (
        <ConfirmDialog title={t('swarm.service.imageTitle', { name: imaging.name })} warning={t('swarm.service.imageWarning')} confirmLabel={t('swarm.service.updateImage')} busy={act.busy} disabled={!image.trim()} error={act.error ? errText(t, act.error) : undefined} onCancel={() => setImaging(null)}
          onConfirm={() => call(imaging, 'image', { image: image.trim() }, () => setImaging(null))}>
          <label className="mb-3 flex flex-col gap-1 text-sm">{t('swarm.service.image')}<input data-testid="sw-image-input" value={image} onChange={(e) => setImage(e.target.value)} className={inputClass} autoComplete="off" /></label>
        </ConfirmDialog>)}
      {del && (
        <TypeConfirm title={t('swarm.service.removeTitle', { name: del.name })} warning={t('swarm.service.removeWarning')} expected={del.name} confirmLabel={t('actions.remove')} busy={act.busy} error={act.error ? errText(t, act.error) : undefined} onCancel={() => setDel(null)}
          onConfirm={(c) => call(del, 'remove', { confirm: c }, () => setDel(null))} />)}
    </div>
  );
}
