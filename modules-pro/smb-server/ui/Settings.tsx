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
  { id: 'access', fields: [F('authMode', 'select', { default: 'guest', options: ['guest', 'users', 'ologicos'] }), F('allowGuestWrite', 'boolean'), F('signing', 'select', { default: 'required', options: ['required', 'enabled'] }), F('accounts', 'secret'), F('ologicosUsers'), F('ologicosGroups'), F('ipAllow'), F('ipDeny')] },
  { id: 'limits', fields: [F('maxConnections', 'number', { default: 100 }), F('connectionsPerMin', 'number', { default: 120 }), F('maxFileMb', 'number', { default: 4096 })] },
];
const ALL = SECTIONS.flatMap((s) => s.fields);
const PANEL = 'shrink-0 [&>div]:overflow-visible';
const csv = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);
const blank = (): Mount => ({ name: '', source: '', rootPath: '', access: 'read', users: [], userFolder: false });

function parseMounts(raw: unknown): Mount[] {
  try { const a = JSON.parse(String(raw ?? '[]')); return Array.isArray(a) ? a.map((m) => ({ ...blank(), ...m, users: Array.isArray(m?.users) ? m.users : [] })) : []; } catch { return []; }
}

/** Navigateur de sous-dossiers d'une source (choix du dossier racine d'un point de montage). La saisie manuelle reste possible. */
function FolderPicker({ source, node, value, onPick }: { source: string; node: string; value: string; onPick: (p: string) => void }) {
  const { t } = useTranslation('mod:smb-server');
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState('');
  const [dirs, setDirs] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || !source) return;
    let live = true;
    apiFetch<{ dirs: string[] }>(`${base}/browse?source=${encodeURIComponent(source)}&node=${encodeURIComponent(node)}&path=${encodeURIComponent(path)}`)
      .then((r) => { if (live) { setDirs(r.dirs); setFailed(false); } }).catch(() => { if (live) { setDirs([]); setFailed(true); } });
    return () => { live = false; };
  }, [open, source, node, path]);
  const parent = path.split('/').slice(0, -1).join('/');
  if (!open) return <div><Button onClick={() => { setPath(value.replace(/^\/+|\/+$/g, '')); setOpen(true); }} disabled={!source}>{t('mount.browse')}</Button></div>;
  return (
    <div className="flex flex-col gap-1 rounded-md border border-hud-border p-2" data-testid="smb-folder-picker">
      <span className="font-mono text-xs text-hud-muted">/{path}</span>
      {failed && <span className="text-xs text-hud-danger">{t('mount.browseFail')}</span>}
      <ul className="max-h-40 overflow-auto">
        {path && <li><button type="button" className="text-hud-primary" onClick={() => setPath(parent)}>.. {t('mount.up')}</button></li>}
        {dirs.map((d) => <li key={d}><button type="button" className="text-hud-primary" onClick={() => setPath(path ? `${path}/${d}` : d)}>{d}</button></li>)}
        {!failed && dirs.length === 0 && <li className="text-xs text-hud-muted">{t('mount.nodirs')}</li>}
      </ul>
      <div className="flex gap-2">
        <Button onClick={() => { onPick(path); setOpen(false); }} data-testid="smb-folder-pick">{t('mount.pick')}</Button>
        <Button onClick={() => setOpen(false)}>{t('mount.close')}</Button>
      </div>
    </div>
  );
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
  const [oloUsers, setOloUsers] = useState<{ id: string; username: string | null; email: string }[] | null>(null);
  const [oloSel, setOloSel] = useState<string[]>(() => String(c.ologicosUsers ?? '').split(',').map((x) => x.trim()).filter(Boolean));
  const [pwSet, setPwSet] = useState<Record<string, boolean>>({});
  const [groups, setGroups] = useState<{ id: string; name: string; memberIds: string[] }[]>([]);
  const [groupSel, setGroupSel] = useState<string[]>(() => String(c.ologicosGroups ?? '').split(',').map((x) => x.trim()).filter(Boolean));
  const [pick, setPick] = useState('');
  const [filter, setFilter] = useState('');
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
    if (instance) apiFetch<{ accounts: string[] }>(`${base}/instances/${instance.id}/accounts`).then((r) => { setExisting(r.accounts); }).catch(() => setExisting([]));
  }, [instance]);
  useEffect(() => {
    apiFetch<{ id: string; name: string; memberIds: string[] }[]>('/api/system/groups').then((g) => setGroups(Array.isArray(g) ? g : [])).catch(() => setGroups([]));
  }, []);
  useEffect(() => {
    apiFetch<{ id: string; username: string | null; email: string }[]>('/api/system/users').then((l) => {
      setOloUsers(l);
      apiFetch<{ set: Record<string, boolean> }>(`${base}/users/smb-status`, { method: 'POST', json: { ids: l.map((u) => u.id) } }).then((r) => setPwSet(r.set)).catch(() => {});
    }).catch(() => setOloUsers(null));
  }, []);

  const touch = () => setCheck(null);
  /** Édition immédiate des comptes d'une instance existante (le serveur fusionne : aucun mot de passe n'est relu). */
  const editAccounts = async (body: Record<string, unknown>) => {
    if (!instance) return;
    setErr(null);
    try {
      const r = await apiFetch<{ accounts: string[] }>(`${base}/instances/${instance.id}/accounts`, { method: 'PATCH', json: body });
      setExisting(r.accounts); touch();
    } catch (e) { setErr(describe(e)); }
  };
  const set = (k: string, v: string | boolean) => { setValues((cur) => ({ ...cur, [k]: v })); touch(); };
  const valueOf = (f: Field) => values[f.key] ?? (f.default !== undefined ? (typeof f.default === 'boolean' ? f.default : String(f.default)) : f.kind === 'boolean' ? false : '');
  const mode = String(valueOf(F('authMode')));
  const users = mode === 'users' || mode === 'ologicos';
  const olo = mode === 'ologicos';
  const toggleOlo = (id: string, on: boolean) => { setOloSel((cur) => (on ? [...new Set([...cur, id])] : cur.filter((x) => x !== id))); touch(); };
  const setMount = (i: number, patch: Partial<Mount>) => { setMounts((cur) => cur.map((m, j) => (j === i ? { ...m, ...patch } : m))); touch(); };
  const invalid = !name.trim() || mounts.length === 0 || mounts.filter((m) => !m.name.trim()).length > 1 || mounts.some((m) => !m.source);

  const config = () => {
    const out: Record<string, unknown> = {};
    for (const f of ALL) {
      if (f.key === 'accounts') { if (!instance && accounts.trim()) out.accounts = accounts; continue; }
      if (f.key === 'ologicosUsers') { out.ologicosUsers = oloSel.join(','); continue; }
      if (f.key === 'ologicosGroups') { out.ologicosGroups = groupSel.join(','); continue; }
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

  const loginOf = (u: { username: string | null; email: string }) => u.username ?? u.email;
  const oloBlock = () => {
    const byId = new Map((oloUsers ?? []).map((u) => [u.id, u]));
    const q = filter.trim().toLowerCase();
    const available = (oloUsers ?? []).filter((u) => !oloSel.includes(u.id) && (!q || loginOf(u).toLowerCase().includes(q) || u.email.toLowerCase().includes(q)));
    return (
      <div key="olo" className="flex flex-col gap-2 rounded-md border border-hud-border p-2 text-sm" data-testid="smb-olo-block">
        <span className="font-medium">{t('settings.ologicosTitle')}</span>
        {oloUsers ? (
          <>
            <ul className="flex flex-col gap-1" data-testid="smb-olo-selected">
              {oloSel.length === 0 && <li className="text-xs text-hud-muted">{t('settings.ologicosNone')}</li>}
              {oloSel.map((id) => {
                const u = byId.get(id); const login = u ? loginOf(u) : id; const has = pwSet[id];
                return (
                  <li key={id} className="flex flex-wrap items-center gap-2" data-testid={`smb-olo-row-${login}`}>
                    <span className="min-w-40 font-medium">{login}{!u && <span className="ml-1 text-xs text-hud-danger">({t('settings.ologicosMissing')})</span>}</span>
                    {u && <span className={`text-xs ${has ? 'text-hud-ok' : 'text-hud-warn'}`}>{t(has ? 'settings.pwSet' : 'settings.pwUnset')}</span>}
                    <Button onClick={() => toggleOlo(id, false)} data-testid={`smb-olo-remove-${login}`}>{t('settings.removeAccount')}</Button>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              {oloUsers.length - oloSel.length > 8 && <input className={`${inputClass} w-44`} value={filter} placeholder={t('settings.ologicosFilter')} aria-label={t('settings.ologicosFilter')} onChange={(e) => setFilter(e.target.value)} />}
              <select className={`${inputClass} w-64`} value={pick} aria-label={t('settings.ologicosAdd')} data-testid="smb-olo-picker"
                onChange={(e) => { if (e.target.value) toggleOlo(e.target.value, true); setPick(''); }}>
                <option value="">{available.length ? t('settings.ologicosAdd') : t('settings.ologicosNoMore')}</option>
                {available.map((u) => <option key={u.id} value={u.id}>{loginOf(u)}{u.username ? ` (${u.email})` : ''}{pwSet[u.id] ? '' : ` — ${t('settings.pwUnset')}`}</option>)}
              </select>
            </div>
          </>
        ) : (
          <label className="flex flex-col gap-1">{t('settings.ologicosManual')}
            <textarea className={`${inputClass} h-20 font-mono text-xs`} value={oloSel.join('\n')} autoComplete="off" spellCheck={false} onChange={(e) => { setOloSel(e.target.value.split(/[\s,]+/).filter(Boolean)); touch(); }} />
          </label>
        )}
        <span className="text-xs text-hud-muted">{t('settings.ologicosHint')}</span>
      </div>
    );
  };

  const toggleGroup = (id: string) => { setGroupSel((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id])); touch(); };
  const groupsBlock = () => (
    <div key="olo-groups" className="flex flex-col gap-2 rounded-md border border-hud-border p-2 text-sm" data-testid="smb-groups-block">
      <span className="font-medium">{t('settings.groupsTitle')}</span>
      {groups.length === 0 ? <p className="text-xs text-hud-muted">{t('settings.groupsNone')}</p> : (
        <ul className="flex flex-col gap-1">
          {groups.map((g) => (
            <li key={g.id}><label className="flex items-center gap-2"><input type="checkbox" checked={groupSel.includes(g.id)} onChange={() => toggleGroup(g.id)} data-testid={`smb-group-${g.name}`} />{g.name}<span className="text-xs text-hud-muted">({t('settings.groupMembers', { count: g.memberIds.length })})</span>{g.memberIds.some((id) => !pwSet[id]) && <span className="text-xs text-hud-warn">{t('settings.groupNoPassword')}</span>}</label></li>
          ))}
        </ul>
      )}
      <span className="text-xs text-hud-muted">{t('settings.groupsHint')}</span>
    </div>
  );

  const control = (f: Field) => {
    if (f.key === 'allowGuestWrite' && users) return null;
    if (f.key === 'signing' && !users) return null;
    if (f.key === 'ologicosUsers') return olo ? oloBlock() : null;
    if (f.key === 'ologicosGroups') return olo ? groupsBlock() : null;
    if (f.key === 'accounts') {
      if (!users) return null;
      return (
        <label key={f.key} className="flex flex-col gap-1 text-sm">{t('module.fields.accounts')}
          {instance && existing.map((n) => (
            <span key={n} className="flex items-center gap-2" data-testid={`smb-account-${n}`}>
              <span className="font-mono text-xs">{n}</span>
              <Button onClick={() => void editAccounts({ remove: [n] })}>{t('settings.removeAccount')}</Button>
            </span>
          ))}
          <textarea className={`${inputClass} h-24 font-mono text-xs`} value={accounts} autoComplete="off" spellCheck={false} data-testid="smb-field-accounts"
            placeholder={t('settings.hints.accounts')} onChange={(e) => { setAccounts(e.target.value); touch(); }} />
          {instance && <div><Button onClick={() => { void editAccounts({ add: accounts }).then(() => setAccounts('')); }} disabled={!accounts.trim()} data-testid="smb-accounts-add">{t('settings.addAccounts')}</Button></div>}
          <span className="text-xs text-hud-muted">{t(instance ? 'settings.accountsEditHint' : 'settings.accountsHint')}</span>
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
        <HudPanel key={s.id} title={t(`settings.sections.${s.id}`)} collapsible defaultOpen={false} className={PANEL}>
          <div className="flex flex-col gap-2" data-testid={`smb-section-${s.id}`}>
            {s.id === 'access' && <p className="text-xs text-hud-muted">{t(users ? 'settings.usersHint' : 'settings.guestHint')}</p>}
            {s.fields.map(control)}
          </div>
        </HudPanel>
      ))}
      <HudPanel title={t('settings.sections.mounts')} collapsible defaultOpen={false} className={PANEL}>
        <div className="flex flex-col gap-2" data-testid="smb-section-mounts">
          <p className="text-xs text-hud-muted">{t('settings.mountsHint')}</p>
          {mounts.map((m, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 rounded-md border border-hud-border p-2 md:grid-cols-2" data-testid={`smb-mount-${i}`}>
              <label className="flex flex-col gap-1 text-sm">{t('mount.name')}
                <input className={inputClass} value={m.name} placeholder={t('mount.rootPlaceholder')} onChange={(e) => setMount(i, { name: e.target.value })} data-testid={`smb-mount-name-${i}`} />
              </label>
              <label className="flex flex-col gap-1 text-sm">{t('mount.source')}
                <select className={inputClass} value={m.source} onChange={(e) => setMount(i, { source: e.target.value })} data-testid={`smb-mount-source-${i}`}>
                  <option value="">{t('settings.pickSource')}</option>
                  {sources.map((s) => <option key={s.ref} value={s.ref}>{s.name} ({s.type}) — {t(`module.options.access.${s.access}`)}</option>)}
                  {m.source && !sources.some((s) => s.ref === m.source) && <option value={m.source}>{m.source}</option>}
                </select>
              </label>
              <div className="flex flex-col gap-1 text-sm">
                <label className="flex flex-col gap-1">{t('mount.rootPath')}
                  <input className={inputClass} value={m.rootPath} placeholder="/" onChange={(e) => setMount(i, { rootPath: e.target.value })} data-testid={`smb-mount-root-${i}`} />
                </label>
                <FolderPicker source={m.source} node={node} value={m.rootPath} onPick={(p) => setMount(i, { rootPath: p })} />
              </div>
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
              {users && (
                <label className="flex items-start gap-2 text-sm md:col-span-2">
                  <input type="checkbox" checked={!!m.userFolder} onChange={(e) => setMount(i, { userFolder: e.target.checked })} data-testid={`smb-mount-userfolder-${i}`} />
                  <span>{t('mount.userFolder')}<span className="block text-xs text-hud-muted">{t('mount.userFolderHint')}</span></span>
                </label>
              )}
              <div className="md:col-span-2"><Button onClick={() => { setMounts((cur) => cur.filter((_, j) => j !== i)); touch(); }}>{t('mount.remove')}</Button></div>
            </div>
          ))}
          <div><Button onClick={() => { setMounts((cur) => [...cur, { ...blank(), name: cur.some((m) => !m.name.trim()) ? 'FOLDER' + (cur.length + 1) : '' }]); touch(); }} data-testid="smb-mount-add">{t('mount.add')}</Button></div>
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
