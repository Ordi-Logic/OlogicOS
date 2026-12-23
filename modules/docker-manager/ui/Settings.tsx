// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : champs conditionnels selon `connectionType`,
// test de connexion (version du moteur, OS, CPU/RAM, conteneurs) et épinglage de la clé d'hôte SSH.
// Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';
import { errText, fmtBytes } from './useDocker';

type Conn = 'ssh' | 'local-socket' | 'tcp-proxy';
const HOST = /^[A-Za-z0-9.:-]{1,253}$/;
interface Form {
  instanceName: string; connectionType: Conn; socketPath: string; host: string; port: string; username: string; authType: 'privateKey' | 'password';
  password: string; privateKey: string; passphrase: string; sshHostKeySha256: string; tlsEnabled: boolean; tlsCa: string; tlsCert: string; tlsKey: string; pollingIntervalSec: string;
}
interface Probe { ok: boolean; error?: string; engine?: { version: string | null; os: string | null; arch: string | null; cpus: number | null; memTotal: number | null }; containers?: { total: number; running: number } }
type Test = { state: 'idle' | 'running' } | ({ state: 'done' } & Probe) | { state: 'fail'; reason: string };

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:docker-manager');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', connectionType: (['ssh', 'local-socket', 'tcp-proxy'].includes(String(c.connectionType)) ? c.connectionType : 'ssh') as Conn,
    socketPath: String(c.socketPath ?? '/var/run/docker.sock'), host: String(c.host ?? ''), port: String(c.port ?? 22), username: String(c.username ?? ''),
    authType: c.authType === 'password' ? 'password' : 'privateKey', password: '', privateKey: '', passphrase: '', sshHostKeySha256: String(c.sshHostKeySha256 ?? ''),
    tlsEnabled: c.tlsEnabled === true, tlsCa: String(c.tlsCa ?? ''), tlsCert: String(c.tlsCert ?? ''), tlsKey: '', pollingIntervalSec: String(c.pollingIntervalSec ?? 15),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [pin, setPin] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));
  const ssh = f.connectionType === 'ssh'; const sock = f.connectionType === 'local-socket'; const tcp = f.connectionType === 'tcp-proxy';
  const port = Number(f.port); const poll = Number(f.pollingIntervalSec);
  const stored = !!instance && c.connectionType === f.connectionType;
  const hasSecret = f.authType === 'password' ? !!f.password || (stored && c.authType === 'password') : !!f.privateKey || (stored && c.authType !== 'password');
  const errors = {
    instanceName: !f.instanceName.trim(),
    socketPath: sock && !f.socketPath.startsWith('/'),
    host: !sock && !HOST.test(f.host.trim()),
    port: !sock && (!Number.isInteger(port) || port < 1 || port > 65535),
    username: ssh && !vault.covers('username') && !f.username.trim(),
    secret: ssh && !vault.covers('privateKey') && !hasSecret,
    pollingIntervalSec: !Number.isFinite(poll) || poll < 5 || poll > 3600,
  };
  const invalid = Object.values(errors).some(Boolean);

  const changeType = (v: Conn) => setF((cur) => ({ ...cur, connectionType: v, port: v === 'ssh' ? '22' : cur.tlsEnabled ? '2376' : '2375' }));
  const changeTls = (on: boolean) => setF((cur) => ({ ...cur, tlsEnabled: on, port: tcp && ['2375', '2376'].includes(cur.port) ? (on ? '2376' : '2375') : cur.port }));

  const secrets = () => ({
    ...(ssh && f.authType === 'password' && f.password ? { password: f.password } : {}), ...(ssh && f.authType === 'privateKey' && f.privateKey ? { privateKey: f.privateKey } : {}),
    ...(ssh && f.passphrase ? { passphrase: f.passphrase } : {}), ...(tcp && f.tlsEnabled && f.tlsKey ? { tlsKey: f.tlsKey } : {}),
  });
  const target = () => (sock ? { socketPath: f.socketPath.trim() } : {
    host: f.host.trim(), port,
    ...(ssh ? { username: f.username.trim(), authType: f.authType, ...(f.sshHostKeySha256.trim() ? { sshHostKeySha256: f.sshHostKeySha256.trim() } : {}) } : { tlsEnabled: f.tlsEnabled, ...(f.tlsEnabled && f.tlsCa ? { tlsCa: f.tlsCa } : {}), ...(f.tlsEnabled && f.tlsCert ? { tlsCert: f.tlsCert } : {}) }),
  });
  const runTest = async () => {
    setTest({ state: 'running' });
    try { setTest({ state: 'done', ...(await apiFetch<Probe>(`/api/modules/${moduleId}/test-connection`, { method: 'POST', json: { instanceId: instance?.id, ...vault.testPayload(), connectionType: f.connectionType, ...target(), ...secrets() } })) }); }
    catch (e) { setTest({ state: 'fail', reason: e instanceof ApiError ? e.message : 'error' }); }
  };
  const fetchPin = async () => {
    setPin(null);
    try { const r = await apiFetch<{ ok: boolean; sha256?: string }>(`/api/modules/${moduleId}/host-key`, { method: 'POST', json: { host: f.host.trim(), port } }); setPin(r.ok && r.sha256 ? r.sha256 : ''); } catch { setPin(''); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid || vault.incomplete) return;
    setSaving(true); setErr(null);
    try {
      const config = {
        instanceName: f.instanceName.trim(), connectionType: f.connectionType, pollingIntervalSec: poll, ...target(), ...secrets(),
        ...(ssh ? { authType: f.authType } : {}),
      };
      const body = { name: f.instanceName.trim(), config };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: { ...body, ...vault.payload() } });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body, ...vault.payload() } });
      onClose();
    } catch (x) { setErr(x instanceof ApiError ? x.message : t('settings.saveError')); setSaving(false); }
  };

  const msg = (k: keyof typeof errors) => (k === 'pollingIntervalSec' ? t('settings.range', { min: 5, max: 3600 }) : k === 'port' ? t('settings.range', { min: 1, max: 65535 }) : t('settings.required'));
  const field = (k: 'instanceName' | 'socketPath' | 'host' | 'port' | 'username' | 'pollingIntervalSec', type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} data-testid={`dm-f-${k}`} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{msg(k)}</span>}</label>);
  const area = (k: 'privateKey' | 'tlsCa' | 'tlsCert' | 'tlsKey', isSecret: boolean) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <textarea className={`${inputClass} font-mono`} rows={4} autoComplete="off" spellCheck={false} data-testid={`dm-f-${k}`} value={f[k]} placeholder={isSecret && instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set(k, e.target.value)} />
      {k === 'privateKey' && errors.secret && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}</label>);
  const pwd = (k: 'password' | 'passphrase') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type="password" autoComplete="off" data-testid={`dm-f-${k}`} value={f[k]} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set(k, e.target.value)} />
      {k === 'password' && errors.secret && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}</label>);
  const canTest = !errors.host && !errors.port && !errors.username && !errors.socketPath && test.state !== 'running';

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="dm-settings">
      {field('instanceName')}<CredentialSourcePicker vault={vault} />
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.connectionType')}</span>
        <select className={inputClass} data-testid="dm-f-connectionType" value={f.connectionType} onChange={(e) => changeType(e.target.value as Conn)}>
          <option value="ssh">{t('settings.type_ssh')}</option><option value="local-socket">{t('settings.type_local-socket')}</option><option value="tcp-proxy">{t('settings.type_tcp-proxy')}</option></select>
        <span className="text-xs text-hud-muted">{t(`settings.hint_${f.connectionType}`)}</span></label>
      {sock && field('socketPath')}
      {!sock && <>{field('host')}{field('port', 'number')}</>}
      {ssh && (
        <>
          {!vault.covers('username') && field('username')}
          {!vault.covers('privateKey') && <>
            <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.authType')}</span>
              <select className={inputClass} data-testid="dm-f-authType" value={f.authType} onChange={(e) => set('authType', e.target.value as Form['authType'])}><option value="privateKey">{t('settings.authKey')}</option><option value="password">{t('settings.authPassword')}</option></select></label>
            {f.authType === 'password' ? pwd('password') : <>{area('privateKey', true)}{pwd('passphrase')}</>}
          </>}
          <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.sshHostKeySha256')}</span>
            <span className="flex gap-2"><input className={inputClass} data-testid="dm-f-pin" value={f.sshHostKeySha256} onChange={(e) => set('sshHostKeySha256', e.target.value)} />
              <Button type="button" data-testid="dm-fetch-pin" disabled={errors.host || errors.port} onClick={() => void fetchPin()}>{t('settings.fetchPin')}</Button></span>
            {pin && <span className="flex items-center gap-2 text-xs"><span className="break-all font-mono text-hud-muted">{pin}</span><Button type="button" className="px-2 py-0.5 text-xs" data-testid="dm-use-pin" onClick={() => { set('sshHostKeySha256', pin); setPin(null); }}>{t('settings.usePin')}</Button></span>}
            {pin === '' && <span className="text-xs text-hud-danger">{t('settings.pinFail')}</span>}
            {!f.sshHostKeySha256 && <span className="text-xs text-hud-warn">{t('settings.pinWarn')}</span>}</label>
        </>)}
      {tcp && (
        <>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" data-testid="dm-f-tls" checked={f.tlsEnabled} onChange={(e) => changeTls(e.target.checked)} />{t('module.fields.tlsEnabled')}</label>
          {f.tlsEnabled && <>{area('tlsCa', false)}{!vault.covers('tlsKey') && <>{area('tlsCert', false)}{area('tlsKey', true)}</>}</>}
          {!f.tlsEnabled && <p className="text-xs text-hud-warn">{t('settings.plainWarn')}</p>}
        </>)}
      {field('pollingIntervalSec', 'number')}
      <div className="flex flex-wrap items-start gap-3">
        <Button type="button" data-testid="dm-test" disabled={!canTest} onClick={() => void runTest()}>{test.state === 'running' ? t('settings.testing') : t('settings.test')}</Button>
        <div role="status" className="flex flex-col text-sm" data-testid="dm-test-result">
          {test.state === 'done' && (test.ok ? (
            <>
              <span className="text-hud-ok" data-testid="dm-test-ok">{t('settings.testOk', { version: test.engine?.version ?? '—' })}</span>
              <span>{t('settings.testHost', { os: test.engine?.os ?? '—', cpus: test.engine?.cpus ?? '—', mem: fmtBytes(test.engine?.memTotal) })}</span>
              <span>{t('settings.testContainers', { running: test.containers?.running ?? 0, total: test.containers?.total ?? 0 })}</span>
            </>) : <span className="text-hud-danger" data-testid="dm-test-fail">{t('settings.testFail', { reason: errText(t, test.error ?? 'error') })}</span>)}
          {test.state === 'fail' && <span className="text-hud-danger">{t('settings.testFail', { reason: errText(t, test.reason) })}</span>}
        </div>
      </div>
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={invalid || vault.incomplete || saving}>{t('save')}</Button></div>
    </form>
  );
}
