// Formulaire d'une instance Traefik : hôte choisi parmi les hôtes déclarés. Un secret vide à l'édition conserve la valeur stockée.
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps } from '@ologicos/sdk';

type Host = { id: string; name: string; host: string | null };
const TEXT = ['apiHost', 'version', 'baseDomain', 'acmeEmail'] as const;
const PORTS = { httpPort: 80, httpsPort: 443, apiPort: 8099 } as const;

export default function Settings({ instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:traefik');
  const c = (instance?.config ?? defaults?.config ?? {}) as Record<string, unknown>;
  const [name, setName] = useState(instance?.name ?? defaults?.name ?? '');
  const [v, setV] = useState<Record<string, string>>(() => ({
    mode: 'docker', version: '3.5.0', acmeChallenge: 'none', dnsProvider: 'cloudflare', hostRef: '',
    ...Object.fromEntries(Object.entries(PORTS).map(([k, d]) => [k, String(d)])),
    ...Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'apiPassword' && k !== 'dnsToken').map(([k, x]) => [k, String(x)])),
  }));
  const [autoExpose, setAutoExpose] = useState(c.autoExpose !== false);
  const [insecure, setInsecure] = useState(c.insecureUpstream === true);
  const [hosts, setHosts] = useState<{ docker: Host[]; ssh: Host[] }>({ docker: [], ssh: [] });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { apiFetch<{ docker: Host[]; ssh: Host[] }>('/api/modules/traefik/hosts').then(setHosts).catch((e) => setErr(String(e.message))); }, []);

  const set = (k: string, x: string) => setV((cur) => ({ ...cur, [k]: x, ...(k === 'mode' ? { hostRef: '' } : {}) }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true); setErr(null);
    const config: Record<string, unknown> = { mode: v.mode, hostRef: v.hostRef, acmeChallenge: v.acmeChallenge, autoExpose, insecureUpstream: insecure };
    for (const k of TEXT) config[k] = (v[k] ?? '').trim();
    for (const k of Object.keys(PORTS)) config[k] = Number(v[k]);
    if (v.acmeChallenge === 'dns') config.dnsProvider = v.dnsProvider;
    for (const k of ['apiPassword', 'dnsToken']) if (v[k]) config[k] = v[k];
    try {
      const body = { name: name.trim(), config };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: body });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId: 'traefik', ...body } });
      onClose();
    } catch (x) { setErr(x instanceof ApiError ? [x.message, ...x.details].join(' — ') : String(x)); setSaving(false); }
  };

  const field = (k: string, type = 'text', extra: object = {}) => (
    <label className="block text-sm">{t(`module.fields.${k}`)}
      <input className={inputClass} type={type} value={v[k] ?? ''} onChange={(e) => set(k, e.target.value)} {...extra} />
    </label>
  );
  const select = (k: string, options: [string, string][]) => (
    <label className="block text-sm">{t(`module.fields.${k}`)}
      <select className={inputClass} value={v[k] ?? ''} onChange={(e) => set(k, e.target.value)}>
        {options.map(([val, label]) => <option key={val} value={val}>{label}</option>)}
      </select>
    </label>
  );
  const secret = (k: string) => field(k, 'password', { autoComplete: 'new-password', placeholder: instance ? t('settings.keep') : '' });
  const list = v.mode === 'native' ? hosts.ssh : hosts.docker;

  return (
    <form onSubmit={submit} className="space-y-3 text-hud-primary">
      <label className="block text-sm">{t('settings.name')}<input className={inputClass} required value={name} onChange={(e) => setName(e.target.value)} /></label>
      {select('mode', ['docker', 'native'].map((o) => [o, t(`options.${o}`)]))}
      {select('hostRef', [['', t('settings.choose')], ...list.map((h): [string, string] => [h.id, h.host ? `${h.name} (${h.host})` : h.name])])}
      {field('version')}
      <div className="grid grid-cols-3 gap-2">{field('httpPort', 'number')}{field('httpsPort', 'number')}{field('apiPort', 'number')}</div>
      {secret('apiPassword')}
      {field('apiHost')}
      {field('baseDomain', 'text', { placeholder: 'home.example.org' })}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={autoExpose} onChange={(e) => setAutoExpose(e.target.checked)} />{t('module.fields.autoExpose')}</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={insecure} onChange={(e) => setInsecure(e.target.checked)} />{t('module.fields.insecureUpstream')}</label>
      {select('acmeChallenge', ['none', 'http', 'tls', 'dns'].map((o) => [o, t(`options.${o}`)]))}
      {v.acmeChallenge !== 'none' && field('acmeEmail', 'email')}
      {v.acmeChallenge === 'dns' && <>{select('dnsProvider', ['cloudflare', 'digitalocean', 'hetzner', 'gandiv5', 'duckdns'].map((o) => [o, o]))}{secret('dnsToken')}</>}
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onClose}>{t('settings.cancel')}</Button>
        <Button type="submit" disabled={saving || !name.trim() || !v.hostRef}>{t('settings.save')}</Button>
      </div>
    </form>
  );
}
