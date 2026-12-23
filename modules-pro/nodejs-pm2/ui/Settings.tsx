// Formulaire d'instance : choix d'une machine déjà déclarée (Linux via SSH, ou hôte Docker), puis du mode d'exécution.
// Aucun identifiant ici : ceux de la machine choisie sont utilisés côté serveur.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, useInstances, useModules, type SettingsProps } from '@ologicos/sdk';
import { base, errCode, errText } from './api';

type Key = 'instanceName' | 'baseDir' | 'containerName' | 'publishedPorts' | 'pollingIntervalSec';
type Kind = 'ssh' | 'docker';
interface Federation { ssh?: { osType?: string; osTypeKey?: string }; docker?: object }

/** Machines visibles par l'utilisateur, d'après les fédérations déclarées par les manifestes (aucun module nommé en dur). */
function useHosts() {
  const { data: modules = [] } = useModules();
  const { data: instances = [] } = useInstances();
  return instances.flatMap((i) => {
    const fed = modules.find((m) => m.id === i.moduleId)?.manifest?.federation as Federation | undefined;
    if (i.enabled === false || !fed) return [];
    const os = fed.ssh && ((fed.ssh.osTypeKey && i.config?.[fed.ssh.osTypeKey]) || fed.ssh.osType);
    const kinds: Kind[] = [...(os === 'linux' ? ['ssh' as const] : []), ...(fed.docker ? ['docker' as const] : [])];
    return kinds.map((kind) => ({ kind, id: i.id, name: i.name, moduleId: i.moduleId }));
  });
}

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const c = instance?.config ?? defaults?.config ?? {};
  const s = (k: string, d = '') => String(c[k] ?? d);
  const [f, setF] = useState<Record<Key, string>>({
    instanceName: instance?.name ?? defaults?.name ?? '', baseDir: s('baseDir', '/srv/ologicos-apps'), containerName: s('containerName', 'ologicos-pm2'),
    publishedPorts: s('publishedPorts', '3000-3019:3000-3019'), pollingIntervalSec: s('pollingIntervalSec', '60'),
  });
  const [host, setHost] = useState(c.hostRef ? `${s('hostKind', 'ssh')}:${s('hostRef')}` : '');
  const [runtime, setRuntime] = useState(s('runtime', 'native'));
  const [nodeVersion, setNodeVersion] = useState(s('nodeVersion', '24'));
  const [networkMode, setNetworkMode] = useState(s('networkMode', 'bridge'));
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const hosts = useHosts();
  const set = (k: Key, v: string) => setF((cur) => ({ ...cur, [k]: v }));
  const [hostKind = 'ssh', hostRef = ''] = host.split(':');
  const effective = hostKind === 'docker' ? 'docker' : runtime;
  const invalid = !f.instanceName.trim() || !hostRef;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true); setErr(null);
    const config = {
      instanceName: f.instanceName.trim(), hostKind, hostRef, runtime: effective, baseDir: f.baseDir.trim(), nodeVersion,
      containerName: f.containerName.trim(), networkMode, publishedPorts: f.publishedPorts.trim(), pollingIntervalSec: Number(f.pollingIntervalSec) || 60,
    };
    try {
      const saved = await apiFetch<{ id?: string }>(instance ? `/api/instances/${instance.id}` : '/api/instances', { method: instance ? 'PATCH' : 'POST', json: { ...(instance ? {} : { moduleId }), name: f.instanceName.trim(), config } });
      // Préparation lancée sans attendre le prochain relevé ; en cas d'échec ici, le job la reprend.
      const id = instance?.id ?? saved?.id;
      if (id) void apiFetch(`${base(id)}/host/ensure`, { method: 'POST', json: {} })?.catch(() => {});
      onClose();
    } catch (x) { setErr(errCode(x)); setSaving(false); }
  };

  const field = (k: Key, type = 'text', hint?: string) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} autoComplete="off" data-testid={`pm-f-${k}`} value={f[k]} onChange={(e) => set(k, e.target.value)} />
      {hint && <span className="text-xs text-hud-muted">{t(`settings.${hint}`)}</span>}</label>);
  const select = (label: string, value: string, onChange: (v: string) => void, options: [string, string][]) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${label}`)}</span>
      <select className={inputClass} data-testid={`pm-f-${label}`} value={value} onChange={(e) => onChange(e.target.value)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>);

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="pm-settings">
      {field('instanceName')}
      {select('hostRef', host, setHost, [['', t('settings.chooseHost')], ...hosts.map((h): [string, string] => [`${h.kind}:${h.id}`, `${h.name} — ${t(`settings.kind_${h.kind}`)}`])])}
      {!hosts.length && <p className="text-xs text-hud-warn">{t('settings.noHost')}</p>}
      {hostKind === 'ssh' && select('runtime', runtime, setRuntime, [['native', t('runtime.native')], ['docker', t('runtime.docker')]])}
      <p className="text-xs text-hud-muted">{t(`settings.hint_${effective}`)}</p>
      <p role="note" className="rounded border border-hud-border p-2 text-xs text-hud-warn" data-testid="pm-install-note">{t(`settings.install_${effective}`)}</p>
      {field('baseDir', 'text', 'baseDirHint')}
      {select('nodeVersion', nodeVersion, setNodeVersion, [['24', 'Node 24'], ['22', 'Node 22']])}
      {effective === 'docker' && <>
        {field('containerName')}
        {select('networkMode', networkMode, setNetworkMode, [['bridge', 'bridge'], ['host', 'host']])}
        {networkMode === 'bridge' && field('publishedPorts', 'text', 'portsHint')}
      </>}
      {field('pollingIntervalSec', 'number')}
      {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err)}</p>}
      <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={invalid || saving}>{t('save')}</Button></div>
    </form>
  );
}
