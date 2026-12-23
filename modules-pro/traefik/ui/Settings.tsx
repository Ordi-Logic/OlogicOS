// Formulaire d'une instance Traefik : hôte choisi parmi les hôtes déclarés. Un secret vide à l'édition conserve la valeur stockée.
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps } from '@ologicos/sdk';

type Host = { id: string; name: string; host: string | null };
const TEXT = ['apiHost', 'version', 'baseDomain', 'extraDomains', 'acmeEmail'] as const;
const EXTERNAL_TEXT = ['apiUrl', 'apiUser', 'publishVia', 'containerName', 'dynamicDir', 'httpEntryPoint', 'httpsEntryPoint', 'certResolver', 'baseDomain', 'extraDomains'] as const;
const PORTS = { httpPort: 80, httpsPort: 443, apiPort: 8099 } as const;

const DOMAIN_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const toList = (s: string) => s.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);

/** Saisie de domaines en pastilles : Entrée, virgule, espace ou perte de focus valident ; la croix retire. Valeur = liste séparée par des virgules. */
function DomainChips({ label, value, exclude, onChange, placeholder, removeLabel, invalidLabel }: {
  label: string; value: string; exclude: string; onChange: (v: string) => void; placeholder: string; removeLabel: string; invalidLabel: string;
}) {
  const [draft, setDraft] = useState('');
  const [bad, setBad] = useState(false);
  const chips = toList(value);
  const commit = (raw: string) => {
    const items = toList(raw);
    if (!items.length) { setDraft(''); setBad(false); return; }
    if (!items.every((x) => DOMAIN_RE.test(x))) { setBad(true); return; }
    onChange([...new Set([...chips, ...items.filter((x) => x !== exclude.trim().toLowerCase())])].join(','));
    setDraft(''); setBad(false);
  };
  return (
    <div className="block text-sm">
      <label>{label}
        <div className={`${inputClass} flex flex-wrap items-center gap-1`}>
          {chips.map((c) => (
            <span key={c} className="flex items-center gap-1 border border-hud-accent px-2 text-xs">
              {c}
              <button type="button" aria-label={`${removeLabel} ${c}`} className="text-hud-muted hover:text-hud-danger" onClick={() => onChange(chips.filter((x) => x !== c).join(','))}>×</button>
            </span>
          ))}
          <input className="min-w-[10rem] flex-1 bg-transparent outline-none" value={draft} placeholder={placeholder}
            onChange={(e) => { const x = e.target.value; if (/[,;\s]$/.test(x)) commit(x); else { setDraft(x); setBad(false); } }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(draft); } else if (e.key === 'Backspace' && !draft && chips.length) onChange(chips.slice(0, -1).join(',')); }}
            onBlur={() => commit(draft)} />
        </div>
      </label>
      {bad && <p role="alert" className="text-xs text-hud-danger">{invalidLabel}</p>}
    </div>
  );
}

export default function Settings({ instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:traefik');
  const c = (instance?.config ?? defaults?.config ?? {}) as Record<string, unknown>;
  const [name, setName] = useState(instance?.name ?? defaults?.name ?? '');
  const [v, setV] = useState<Record<string, string>>(() => ({
    mode: 'docker', version: '3.5.0', acmeChallenge: 'none', dnsProvider: 'cloudflare', hostRef: '', publishVia: 'none', httpEntryPoint: 'web', httpsEntryPoint: 'websecure',
    ...Object.fromEntries(Object.entries(PORTS).map(([k, d]) => [k, String(d)])),
    ...Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'apiPassword' && k !== 'dnsToken').map(([k, x]) => [k, String(x)])),
  }));
  const [autoExpose, setAutoExpose] = useState(c.autoExpose !== false);
  const [insecure, setInsecure] = useState(c.insecureUpstream === true);
  const [hosts, setHosts] = useState<{ docker: Host[]; ssh: Host[] }>({ docker: [], ssh: [] });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [insecureApi, setInsecureApi] = useState(c.insecureApi === true);
  useEffect(() => { apiFetch<{ docker: Host[]; ssh: Host[] }>('/api/modules/traefik/hosts').then(setHosts).catch((e) => setErr(String(e.message))); }, []);

  const set = (k: string, x: string) => setV((cur) => ({ ...cur, [k]: x, ...(k === 'mode' || k === 'publishVia' ? { hostRef: '' } : {}) }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true); setErr(null);
    const config: Record<string, unknown> = { mode: v.mode, hostRef: v.hostRef, autoExpose, insecureUpstream: insecure };
    if (external) {
      for (const k of EXTERNAL_TEXT) config[k] = (v[k] ?? '').trim();
      Object.assign(config, { insecureApi, httpsPort: Number(v.httpsPort) });
    } else {
      for (const k of TEXT) config[k] = (v[k] ?? '').trim();
      for (const k of Object.keys(PORTS)) config[k] = Number(v[k]);
      config.acmeChallenge = v.acmeChallenge;
      if (v.acmeChallenge === 'dns') config.dnsProvider = v.dnsProvider;
    }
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
  const external = v.mode === 'external';
  const publishing = external && v.publishVia !== 'none';
  const list = v.mode === 'native' || v.publishVia === 'ssh' && external ? hosts.ssh : hosts.docker;
  const hostSelect = select('hostRef', [['', t('settings.choose')], ...list.map((h): [string, string] => [h.id, h.host ? `${h.name} (${h.host})` : h.name])]);
  const domainChips = (
    <DomainChips label={t('module.fields.extraDomains')} value={v.extraDomains ?? ''} exclude={v.baseDomain ?? ''} onChange={(x) => set('extraDomains', x)}
      placeholder={t('settings.domainPlaceholder')} removeLabel={t('settings.removeDomain')} invalidLabel={t('settings.invalidDomain')} />
  );
  const check = (label: string, checked: boolean, onChange: (x: boolean) => void) => (
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />{t(`module.fields.${label}`)}</label>
  );

  return (
    <form onSubmit={submit} className="space-y-3 text-hud-primary">
      <label className="block text-sm">{t('settings.name')}<input className={inputClass} required value={name} onChange={(e) => setName(e.target.value)} /></label>
      {select('mode', ['docker', 'native', 'external'].map((o) => [o, t(`options.${o}`)]))}
      {external ? (
        <>
          {field('apiUrl', 'url', { required: true, placeholder: 'https://traefik.example.org' })}
          {field('apiUser', 'text', { autoComplete: 'off' })}
          <label className="block text-sm">{t('module.fields.apiPasswordExisting')}
            <input className={inputClass} type="password" autoComplete="new-password" placeholder={instance ? t('settings.keep') : ''} value={v.apiPassword ?? ''} onChange={(e) => set('apiPassword', e.target.value)} />
          </label>
          {check('insecureApi', insecureApi, setInsecureApi)}
          {select('publishVia', ['none', 'docker', 'ssh'].map((o) => [o, t(`options.publish_${o}`)]))}
          {publishing && (
            <>
              {hostSelect}
              {v.publishVia === 'docker' && field('containerName', 'text', { required: true, placeholder: 'traefik' })}
              {field('dynamicDir', 'text', { required: true, placeholder: '/etc/traefik/dynamic' })}
              <p className="text-xs text-hud-muted">{t('settings.dirHelp')}</p>
              <div className="grid grid-cols-2 gap-2">{field('httpEntryPoint')}{field('httpsEntryPoint')}</div>
              {field('certResolver')}
              {field('baseDomain', 'text', { placeholder: 'home.example.org' })}
              {domainChips}
              {check('autoExpose', autoExpose, setAutoExpose)}
              {check('insecureUpstream', insecure, setInsecure)}
            </>
          )}
          {field('httpsPort', 'number')}
        </>
      ) : (
        <>
          {hostSelect}
          {field('version')}
          <div className="grid grid-cols-3 gap-2">{field('httpPort', 'number')}{field('httpsPort', 'number')}{field('apiPort', 'number')}</div>
          {secret('apiPassword')}
          {field('apiHost')}
          {field('baseDomain', 'text', { placeholder: 'home.example.org' })}
              {domainChips}
          {check('autoExpose', autoExpose, setAutoExpose)}
          {check('insecureUpstream', insecure, setInsecure)}
          {select('acmeChallenge', ['none', 'http', 'tls', 'dns'].map((o) => [o, t(`options.${o}`)]))}
          {v.acmeChallenge !== 'none' && field('acmeEmail', 'email')}
          {v.acmeChallenge === 'dns' && <>{select('dnsProvider', ['cloudflare', 'digitalocean', 'hetzner', 'gandiv5', 'duckdns'].map((o) => [o, o]))}{secret('dnsToken')}</>}
        </>
      )}
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onClose}>{t('settings.cancel')}</Button>
        <Button type="submit" disabled={saving || !name.trim() || ((!external || publishing) && !v.hostRef)}>{t('settings.save')}</Button>
      </div>
    </form>
  );
}
