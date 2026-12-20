// Formulaire d'un serveur SMB. Les comptes (secret) ne sont jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, HudPanel, inputClass, type SettingsProps, useRunOnDraft } from '@ologicos/sdk';
import { base, type Mount } from './api';

type Kind = 'text' | 'number' | 'boolean' | 'select' | 'secret';
interface Field { key: string; kind: Kind; default?: string | number | boolean; options?: string[] }
const F = (key: string, kind: Kind = 'text', o: Partial<Field> = {}): Field => ({ key, kind, ...o });

const SECTIONS: { id: string; fields: Field[] }[] = [
  { id: 'server', fields: [F('shareName', 'text', { default: 'share' }), F('serverName', 'text', { default: 'OLOGICOS' }), F('workgroup', 'text', { default: 'WORKGROUP' }), F('port', 'number', { default: 445 }), F('bindAddress')] },
  { id: 'access', fields: [F('authMode', 'select', { default: 'guest', options: ['guest', 'users'] }), F('allowGuestWrite', 'boolean'), F('signing', 'select', { default: 'required', options: ['required', 'enabled'] }), F('accounts', 'secret'), F('ipAllow'), F('ipDeny')] },
  { id: 'limits', fields: [F('maxConnections', 'number', { default: 100 }), F('connectionsPerMin', 'number', { default: 120 }), F('maxFileMb', 'number', { default: 4096 })] },
];
const ALL = SECTIONS.flatMap((s) => s.fields);
const PANEL = 'shrink-0 [&>div]:overflow-visible';
const csv = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);
const blank = (): Mount => ({ name: '', source: '', rootPath: '', access: 'read', users: [] });

function parseMounts(raw: unknown): Mount[] {
  try { const a = JSON.parse(String(raw ?? '[]')); return Array.isArray(a) ? a.map((m) => ({ ...blank(), ...m, users: Array.isArray(m?.users) ? m.users : [] })) : []; } catch { return []; }
}

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:smb-server');
  const c = instance?.config ?? defaults?.config ?? {};
  const [name, setName] = useState(instance?.name ?? defaults?.name ?? '');
  const [values, setValues] = useState<Record<string, string | boolean>>(() => Object.fromEntries(
    Object.entries(c).filter(([k]) => k !== 'accounts' && k !== 'mounts').map(([k, v]) => [k, typeof v === 'boolean' ? v : String(v)]),
  ));
  const [mounts, setMounts] = useState<Mount[]>(() => parseMounts(c.mounts));
  const [accounts, setAccounts] = useState('');
  const [existing, setExisting] = useState<string[]>([]);
  const [sources, setSources] = useState<{ ref: string; name: string; type: string; access: string }[]>([]);
  const [check, setCheck] = useState<{ ok: boolean; problems: string[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const draftNode = useRunOnDraft();
  const node = instance ? (instance.satelliteId ?? '') : (draftNode ?? '');

  useEffect(() => {
    apiFetch<{ sources: { ref: string; name: string; type: string; access: string }[] }>(`${base}/sources?node=${encodeURIComponent(node)}`).then((r) => setSources(r.sources)).catch(() => setSources([]));
  }, [node]);
  useEffect(() => {
    if (instance) apiFetch<{ accounts: string[] }>(`${base}/instances/${instance.id}/accounts`).then((r) => setExisting(r.accounts)).catch(() => setExisting([]));
  }, [instance]);

  const touch = () => setCheck(null);
  const set = (k: string, v: string | boolean) => { setValues((cur) => ({ ...cur, [k]: v })); touch(); };
  const valueOf = (f: Field) => values[f.key] ?? (f.default !== undefined ? (typeof f.default === 'boolean' ? f.default : String(f.default)) : f.kind === 'boolean' ? false : '');
  const users = String(valueOf(F('authMode'))) === 'users';
  const setMount = (i: number, patch: Partial<Mount>) => { setMounts((cur) => cur.map((m, j) => (j === i ? { ...m, ...patch } : m))); touch(); };
  const invalid = !name.trim() || mounts.length === 0 || mounts.some((m) => !m.name.trim() || !m.source);

  const config = () => {
    const out: Record<string, unknown> = {};
    for (const f of ALL) {
      if (f.key === 'accounts') { if (accounts.trim()) out.accounts = accounts; continue; }
      const v = valueOf(f);
      if (f.kind === 'boolean') { out[f.key] = v === true; continue; }
      const s = String(v);
      if (f.kind === 'number') { if (s.trim()) out[f.key] = Number(s); continue; }
      if (s.trim() || instance) out[f.key] = s.trim();
    }
    out.mounts = JSON.stringify(mounts.map((m) => ({ ...m, name: m.name.trim(), rootPath: m.rootPath.trim() })));
    return out;
  };
  const describe = (e: unknown) => (e instanceof ApiError ? [e.message, ...e.details].join(' — ') : t('errors.FAILED'));
  const runCheck = async () => {
    setErr(null);
    try { setCheck(await apiFetch(`${base}/check-config`, { method: 'POST', json: { instanceId: instance?.id, node, config: config() } })); } catch (e) { setErr(describe(e)); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid) return;
    setSaving(true); setErr(null);
    try {
      const body = { name: name.trim(), config: config() };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: body });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body } });
      onClose();
    } catch (x) { setErr(describe(x)); setSaving(false); }
  };

  const control = (f: Field) => {
    if (f.key === 'allowGuestWrite' && users) return null;
    if (f.key === 'signing' && !users) return null;
    if (f.key === 'accounts') {
      if (!users) return null;
      return (
        <label key={f.key} className="flex flex-col gap-1 text-sm">{t('module.fields.accounts')}
          <textarea className={`${inputClass} h-24 font-mono text-xs`} value={accounts} autoComplete="off" spellCheck={false} data-testid="smb-field-accounts"
            placeholder={instance ? t('settings.keepSecret') : t('settings.hints.accounts')} onChange={(e) => { setAccounts(e.target.value); touch(); }} />
          <span className="text-xs text-hud-muted">{existing.length > 0 ? t('settings.accountsExisting', { names: existing.join(', ') }) : t('settings.accountsHint')}</span>
        </label>
      );
    }
    const label = t(`module.fields.${f.key}`);
    if (f.kind === 'boolean') return <label key={f.key} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={valueOf(f) === true} onChange={(e) => set(f.key, e.target.checked)} data-testid={`smb-field-${f.key}`} />{label}</label>;
    const common = { className: inputClass, value: String(valueOf(f)), 'data-testid': `smb-field-${f.key}` };
    return (
      <label key={f.key} className="flex flex-col gap-1 text-sm">{label}
        {f.kind === 'select'
          ? <select {...common} onChange={(e) => set(f.key, e.target.value)}>{f.options!.map((o) => <option key={o} value={o}>{t(`module.options.${f.key}.${o}`)}</option>)}</select>
          : <input {...common} type={f.kind === 'number' ? 'number' : 'text'} autoComplete="off" placeholder={t(`settings.hints.${f.key}`, { defaultValue: '' })} onChange={(e) => set(f.key, e.target.value)} />}
      </label>
    );
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 p-1" aria-label={t('settings.title')}>
      <label className="flex flex-col gap-1 text-sm">{t('settings.name')} *
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} data-testid="smb-field-name" />
      </label>
      {SECTIONS.map((s) => (
        <HudPanel key={s.id} title={t(`settings.sections.${s.id}`)} collapsible defaultOpen={s.id !== 'limits'} className={PANEL}>
          <div className="flex flex-col gap-2" data-testid={`smb-section-${s.id}`}>
            {s.id === 'access' && <p className="text-xs text-hud-muted">{t(users ? 'settings.usersHint' : 'settings.guestHint')}</p>}
            {s.fields.map(control)}
          </div>
        </HudPanel>
      ))}
      <HudPanel title={t('settings.sections.mounts')} defaultOpen className={PANEL}>
        <div className="flex flex-col gap-2" data-testid="smb-section-mounts">
          <p className="text-xs text-hud-muted">{t('settings.mountsHint')}</p>
          {mounts.map((m, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 rounded-md border border-hud-border p-2 md:grid-cols-2" data-testid={`smb-mount-${i}`}>
              <label className="flex flex-col gap-1 text-sm">{t('mount.name')}
                <input className={inputClass} value={m.name} placeholder="FOLDER1" onChange={(e) => setMount(i, { name: e.target.value })} data-testid={`smb-mount-name-${i}`} />
              </label>
              <label className="flex flex-col gap-1 text-sm">{t('mount.source')}
                <select className={inputClass} value={m.source} onChange={(e) => setMount(i, { source: e.target.value })} data-testid={`smb-mount-source-${i}`}>
                  <option value="">{t('settings.pickSource')}</option>
                  {sources.map((s) => <option key={s.ref} value={s.ref}>{s.name} ({s.type}) — {t(`module.options.access.${s.access}`)}</option>)}
                  {m.source && !sources.some((s) => s.ref === m.source) && <option value={m.source}>{m.source}</option>}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">{t('mount.rootPath')}
                <input className={inputClass} value={m.rootPath} placeholder="/" onChange={(e) => setMount(i, { rootPath: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1 text-sm">{t('mount.access')}
                <select className={inputClass} value={m.access} onChange={(e) => setMount(i, { access: e.target.value as Mount['access'] })} data-testid={`smb-mount-access-${i}`}>
                  {['read', 'write', 'none'].map((a) => <option key={a} value={a}>{t(`module.options.access.${a}`)}</option>)}
                </select>
              </label>
              {users && (
                <label className="flex flex-col gap-1 text-sm md:col-span-2">{t('mount.users')}
                  <input className={inputClass} value={m.users.join(', ')} placeholder={t('mount.usersHint')} onChange={(e) => setMount(i, { users: csv(e.target.value) })} />
                </label>
              )}
              <div className="md:col-span-2"><Button onClick={() => { setMounts((cur) => cur.filter((_, j) => j !== i)); touch(); }}>{t('mount.remove')}</Button></div>
            </div>
          ))}
          <div><Button onClick={() => { setMounts((cur) => [...cur, blank()]); touch(); }} data-testid="smb-mount-add">{t('mount.add')}</Button></div>
        </div>
      </HudPanel>
      <div className="flex items-center gap-2">
        <Button onClick={() => void runCheck()} disabled={invalid}>{t('settings.check')}</Button>
        {check && <span role="status" className={`text-sm ${check.ok ? 'text-hud-ok' : 'text-hud-danger'}`}>{check.ok ? t('settings.checkOk') : check.problems.map((p) => t(`errors.${p}`, { defaultValue: p })).join(' · ')}</span>}
      </div>
      {err && <p className="text-sm text-hud-danger" role="alert">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('settings.cancel')}</Button>
        <Button variant="primary" type="submit" disabled={invalid || saving} data-testid="smb-save">{t('settings.save')}</Button>
      </div>
    </form>
  );
}
