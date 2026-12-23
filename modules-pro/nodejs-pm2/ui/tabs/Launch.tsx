import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass } from '@ologicos/sdk';
import Expose from '../Expose';
import { appBase, errCode, errText, type App, type LaunchSettings } from '../api';

const DEFAULTS: LaunchSettings = { type: 'script', entry: 'index.js', port: null, execMode: 'fork', instances: 1, args: [], nodeArgs: [], maxMemoryRestart: null, autorestart: true, maxRestarts: 16, restartDelay: 0, cronRestart: null, env: {}, loadDotenv: false, buildScript: null, persistent: [], healthDelaySec: 8 };
const lines = (v: string) => v.split('\n').map((s) => s.trim()).filter(Boolean);

export default function Launch({ instanceId, app, canAct, onChanged }: { instanceId: string; app: App; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const s = app.settings ?? DEFAULTS;
  const [f, setF] = useState({
    ...s, port: s.port ? String(s.port) : '', instances: String(s.instances), args: s.args.join('\n'), nodeArgs: s.nodeArgs.join('\n'), maxMemoryRestart: s.maxMemoryRestart ?? '', cronRestart: s.cronRestart ?? '',
    env: Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join('\n'), buildScript: s.buildScript ?? '', persistent: s.persistent.join('\n'),
  });
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [err, setErr] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => { setState('idle'); setF((c) => ({ ...c, [k]: v })); };
  const npm = f.type === 'npm';
  const cluster = f.execMode === 'cluster' && !npm;

  const save = async () => {
    setState('saving'); setErr(null);
    const env = Object.fromEntries(lines(f.env).map((l) => { const i = l.indexOf('='); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)]; }));
    const body = { ...f, port: f.port ? Number(f.port) : null, execMode: npm ? 'fork' : f.execMode, instances: f.instances === 'max' ? 'max' : Number(f.instances), args: lines(f.args), nodeArgs: lines(f.nodeArgs), env, persistent: lines(f.persistent), maxMemoryRestart: f.maxMemoryRestart || null, cronRestart: f.cronRestart || null, buildScript: f.buildScript || null };
    try { await apiFetch(`${appBase(instanceId, app.name)}/settings`, { method: 'PUT', json: body }); setState('saved'); onChanged(); }
    catch (e) { setErr(errCode(e)); setState('idle'); }
  };
  const label = (k: string, child: React.ReactNode, hint?: string) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`launch.${k}`)}</span>{child}{hint && <span className="text-xs text-hud-muted">{t(`launch.${hint}`)}</span>}</label>);
  const text = (k: 'entry' | 'maxMemoryRestart' | 'cronRestart' | 'instances', hint?: string, disabled = false) => label(k, <input className={inputClass} value={f[k]} disabled={disabled} onChange={(e) => set(k, e.target.value)} />, hint);
  const num = (k: 'maxRestarts' | 'restartDelay' | 'healthDelaySec', hint?: string) => label(k, <input className={inputClass} type="number" value={f[k]} onChange={(e) => set(k, Number(e.target.value))} />, hint);
  const area = (k: 'args' | 'nodeArgs' | 'env' | 'persistent', hint: string) => label(k, <textarea className={`${inputClass} font-mono text-xs`} rows={3} value={f[k]} onChange={(e) => set(k, e.target.value)} />, hint);
  const check = (k: 'autorestart' | 'loadDotenv', disabled = false) => <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f[k]} disabled={disabled} onChange={(e) => set(k, e.target.checked)} />{t(`launch.${k}`)}</label>;

  return (
    <div className="flex max-w-3xl flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {label('type', <select className={inputClass} value={f.type} onChange={(e) => set('type', e.target.value as LaunchSettings['type'])}><option value="script">{t('launch.typeScript')}</option><option value="npm">{t('launch.typeNpm')}</option></select>)}
        {text('entry', npm ? 'entryNpm' : 'entryScript')}
        {label('execMode', <select className={inputClass} data-testid="pm-exec-mode" value={npm ? 'fork' : f.execMode} disabled={npm} onChange={(e) => set('execMode', e.target.value as LaunchSettings['execMode'])}><option value="fork">fork</option><option value="cluster">cluster</option></select>, npm ? 'clusterNpm' : 'clusterHint')}
        {text('instances', 'instancesHint', !cluster)}
        {text('maxMemoryRestart', 'memoryHint')}{text('cronRestart', 'cronHint')}
        {num('maxRestarts')}{num('restartDelay', 'delayHint')}
        {label('buildScript', <select className={inputClass} value={f.buildScript} onChange={(e) => set('buildScript', e.target.value)}><option value="">{t('launch.noBuild')}</option>{app.scripts.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}</select>)}
        {label('port', <input className={inputClass} type="number" min={1} max={65535} data-testid="pm-port" value={f.port} onChange={(e) => set('port', e.target.value)} />, 'portHint')}
        {num('healthDelaySec', 'healthHint')}
        {area('args', 'onePerLine')}{area('nodeArgs', 'onePerLine')}{area('env', 'envHint')}{area('persistent', 'persistentHint')}
      </div>
      {check('autorestart')}{check('loadDotenv', npm)}
      {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err)}</p>}
      <div className="flex items-center gap-2"><Button variant="primary" data-testid="pm-launch-save" disabled={!canAct || state === 'saving'} onClick={() => void save()}>{t('launch.apply')}</Button>
        {state === 'saved' && <span role="status" className="text-sm text-hud-ok">{t('launch.applied')}</span>}</div>
      <Expose key={String(app.settings?.port)} instanceId={instanceId} app={app.name} canAct={canAct} />
    </div>
  );
}
