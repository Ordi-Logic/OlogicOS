// Formulaire d'un serveur NFS : ports, identification (IP + idmap uid/gid → comptes OlogicOS), exports (sources du gestionnaire de fichiers).
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, HudPanel, inputClass, type SettingsProps, useRunOnDraft } from '@ologicos/sdk';
import { base, type Export, type IdmapRow } from './api';

type Kind = 'text' | 'number' | 'boolean' | 'select';
interface Field { key: string; kind: Kind; default?: string | number | boolean; options?: string[] }
const F = (key: string, kind: Kind = 'text', o: Partial<Field> = {}): Field => ({ key, kind, ...o });

const SECTIONS: { id: string; fields: Field[] }[] = [
  { id: 'server', fields: [F('port', 'number', { default: 2049 }), F('portmapPort', 'number', { default: 0 }), F('bindAddress')] },
  { id: 'access', fields: [F('authMode', 'select', { default: 'guest', options: ['guest', 'idmap'] }), F('squash', 'select', { default: 'root', options: ['root', 'all', 'none'] }), F('allowGuestWrite', 'boolean'), F('anonFallback', 'boolean'), F('anonUid', 'number', { default: 65534 }), F('anonGid', 'number', { default: 65534 }), F('ipAllow'), F('ipDeny')] },
  { id: 'limits', fields: [F('maxConnections', 'number', { default: 100 }), F('connectionsPerMin', 'number', { default: 120 }), F('maxFileMb', 'number', { default: 4096 })] },
];
const ALL = SECTIONS.flatMap((s) => s.fields);
const PANEL = 'shrink-0 [&>div]:overflow-visible';
const csv = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);
const blank = (): Export => ({ name: '', source: '', rootPath: '', access: 'read', users: [], userFolder: false, ipAllow: [], ipDeny: [] });
interface SysUser { id: string; username: string | null; email: string }

function parseExports(raw: unknown): Export[] {
  try {
    const a = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(a) ? a.map((m) => ({ ...blank(), ...m, users: Array.isArray(m?.users) ? m.users : [], ipAllow: Array.isArray(m?.ipAllow) ? m.ipAllow : [], ipDeny: Array.isArray(m?.ipDeny) ? m.ipDeny : [] })) : [];
  } catch { return []; }
}
function parseIdmap(raw: unknown): IdmapRow[] {
  return String(raw ?? '').split('\n').map((l) => /^\s*(\d+)(?::(\d+))?\s*=\s*(\S+)\s*$/.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => ({ uid: m[1], gid: m[2] ?? '', userId: m[3] }));
}

/** Navigateur de sous-dossiers d'une source (choix du dossier racine d'un export). La saisie manuelle reste possible. */
function FolderPicker({ source, node, value, onPick }: { source: string; node: string; value: string; onPick: (p: string) => void }) {
  const { t } = useTranslation('mod:nfs-server');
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
  if (!open) return <div><Button onClick={() => { setPath(value.replace(/^\/+|\/+$/g, '')); setOpen(true); }} disabled={!source}>{t('export.browse')}</Button></div>;
  return (
    <div className="flex flex-col gap-1 rounded-md border border-hud-border p-2" data-testid="nfs-folder-picker">
      <span className="font-mono text-xs text-hud-muted">/{path}</span>
      {failed && <span className="text-xs text-hud-danger">{t('export.browseFail')}</span>}
      <ul className="max-h-40 overflow-auto">
        {path && <li><button type="button" className="text-hud-primary" onClick={() => setPath(parent)}>.. {t('export.up')}</button></li>}
        {dirs.map((d) => <li key={d}><button type="button" className="text-hud-primary" onClick={() => setPath(path ? `${path}/${d}` : d)}>{d}</button></li>)}
        {!failed && dirs.length === 0 && <li className="text-xs text-hud-muted">{t('export.nodirs')}</li>}
      </ul>
      <div className="flex gap-2">
        <Button onClick={() => { onPick(path); setOpen(false); }} data-testid="nfs-folder-pick">{t('export.pick')}</Button>
        <Button onClick={() => setOpen(false)}>{t('export.close')}</Button>
      </div>
    </div>
  );
}

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:nfs-server');
  const c = instance?.config ?? defaults?.config ?? {};
  const [name, setName] = useState(instance?.name ?? defaults?.name ?? '');
  const [values, setValues] = useState<Record<string, string | boolean>>(() => Object.fromEntries(
    Object.entries(c).filter(([k]) => k !== 'exports' && k !== 'idmap').map(([k, v]) => [k, typeof v === 'boolean' ? v : String(v)]),
  ));
  const [exportsList, setExports] = useState<Export[]>(() => parseExports(c.exports));
  const [idmap, setIdmap] = useState<IdmapRow[]>(() => parseIdmap(c.idmap));
  const [users, setUsers] = useState<SysUser[] | null>(null);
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
    apiFetch<SysUser[]>('/api/system/users').then((l) => setUsers(Array.isArray(l) ? l : null)).catch(() => setUsers(null));
  }, []);

  const touch = () => setCheck(null);
  const set = (k: string, v: string | boolean) => { setValues((cur) => ({ ...cur, [k]: v })); touch(); };
  const valueOf = (f: Field) => values[f.key] ?? (f.default !== undefined ? (typeof f.default === 'boolean' ? f.default : String(f.default)) : f.kind === 'boolean' ? false : '');
  const mode = String(valueOf(F('authMode')));
  const mapped = mode === 'idmap';
  const setExport = (i: number, patch: Partial<Export>) => { setExports((cur) => cur.map((m, j) => (j === i ? { ...m, ...patch } : m))); touch(); };
  const setRow = (i: number, patch: Partial<IdmapRow>) => { setIdmap((cur) => cur.map((r, j) => (j === i ? { ...r, ...patch } : r))); touch(); };
  const loginOf = (u: SysUser) => u.username ?? u.email;
  const idmapBad = mapped && idmap.some((r) => !/^\d{1,10}$/.test(r.uid) || (r.gid !== '' && !/^\d{1,10}$/.test(r.gid)) || !r.userId);
  const invalid = !name.trim() || exportsList.length === 0 || exportsList.some((m) => !m.name.trim() || !m.source) || idmapBad;

  const config = () => {
    const out: Record<string, unknown> = {};
    for (const f of ALL) {
      const v = valueOf(f);
      if (f.kind === 'boolean') { out[f.key] = v === true; continue; }
      const s = String(v);
      if (f.kind === 'number') { if (s.trim()) out[f.key] = Number(s); continue; }
      if (s.trim() || instance) out[f.key] = s.trim();
    }
    out.idmap = idmap.map((r) => `${r.uid}${r.gid !== '' ? `:${r.gid}` : ''}=${r.userId}`).join('\n');
    out.exports = JSON.stringify(exportsList.map((m) => ({ ...m, name: m.name.trim().replace(/^\/+/, ''), rootPath: m.rootPath.trim() })));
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
    if (['squash'].includes(f.key) && !mapped) return null;
    if (f.key === 'anonFallback' && !mapped) return null;
    const label = t(`module.fields.${f.key}`);
    if (f.kind === 'boolean') return <label key={f.key} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={valueOf(f) === true} onChange={(e) => set(f.key, e.target.checked)} data-testid={`nfs-field-${f.key}`} />{label}</label>;
    const common = { className: inputClass, value: String(valueOf(f)), 'data-testid': `nfs-field-${f.key}` };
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
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} data-testid="nfs-field-name" />
      </label>
      {SECTIONS.map((s) => (
        <HudPanel key={s.id} title={t(`settings.sections.${s.id}`)} collapsible defaultOpen={false} className={PANEL}>
          <div className="flex flex-col gap-2" data-testid={`nfs-section-${s.id}`}>
            {s.id === 'access' && <p className="text-xs text-hud-muted">{t(mapped ? 'settings.idmapHint' : 'settings.guestHint')}</p>}
            {s.fields.map(control)}
          </div>
        </HudPanel>
      ))}
      {mapped && (
        <HudPanel title={t('settings.sections.idmap')} collapsible defaultOpen className={PANEL}>
          <div className="flex flex-col gap-2" data-testid="nfs-section-idmap">
            <p className="text-xs text-hud-muted">{t('settings.idmapExplain')}</p>
            {idmap.map((r, i) => (
              <div key={i} className="flex flex-wrap items-end gap-2" data-testid={`nfs-idmap-${i}`}>
                <label className="flex w-28 flex-col gap-1 text-sm">uid
                  <input className={inputClass} inputMode="numeric" value={r.uid} onChange={(e) => setRow(i, { uid: e.target.value })} data-testid={`nfs-idmap-uid-${i}`} />
                </label>
                <label className="flex w-28 flex-col gap-1 text-sm">gid
                  <input className={inputClass} inputMode="numeric" value={r.gid} placeholder={t('idmap.anyGid')} onChange={(e) => setRow(i, { gid: e.target.value })} />
                </label>
                <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">{t('idmap.account')}
                  {users ? (
                    <select className={inputClass} value={r.userId} onChange={(e) => setRow(i, { userId: e.target.value })} data-testid={`nfs-idmap-user-${i}`}>
                      <option value="">{t('idmap.pick')}</option>
                      {users.map((u) => <option key={u.id} value={u.id}>{loginOf(u)}{u.username ? ` (${u.email})` : ''}</option>)}
                      {r.userId && !users.some((u) => u.id === r.userId) && <option value={r.userId}>{r.userId}</option>}
                    </select>
                  ) : <input className={inputClass} value={r.userId} onChange={(e) => setRow(i, { userId: e.target.value })} />}
                </label>
                <Button onClick={() => { setIdmap((cur) => cur.filter((_, j) => j !== i)); touch(); }}>{t('idmap.remove')}</Button>
              </div>
            ))}
            <div><Button onClick={() => { setIdmap((cur) => [...cur, { uid: '', gid: '', userId: '' }]); touch(); }} data-testid="nfs-idmap-add">{t('idmap.add')}</Button></div>
          </div>
        </HudPanel>
      )}
      <HudPanel title={t('settings.sections.exports')} collapsible defaultOpen={false} className={PANEL}>
        <div className="flex flex-col gap-2" data-testid="nfs-section-exports">
          <p className="text-xs text-hud-muted">{t('settings.exportsHint')}</p>
          {exportsList.map((m, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 rounded-md border border-hud-border p-2 md:grid-cols-2" data-testid={`nfs-export-${i}`}>
              <label className="flex flex-col gap-1 text-sm">{t('export.name')}
                <input className={inputClass} value={m.name} placeholder={t('export.namePlaceholder')} onChange={(e) => setExport(i, { name: e.target.value })} data-testid={`nfs-export-name-${i}`} />
              </label>
              <label className="flex flex-col gap-1 text-sm">{t('export.source')}
                <select className={inputClass} value={m.source} onChange={(e) => setExport(i, { source: e.target.value })} data-testid={`nfs-export-source-${i}`}>
                  <option value="">{t('settings.pickSource')}</option>
                  {sources.map((s) => <option key={s.ref} value={s.ref}>{s.name} ({s.type}) — {t(`module.options.access.${s.access}`)}</option>)}
                  {m.source && !sources.some((s) => s.ref === m.source) && <option value={m.source}>{m.source}</option>}
                </select>
              </label>
              <div className="flex flex-col gap-1 text-sm">
                <label className="flex flex-col gap-1">{t('export.rootPath')}
                  <input className={inputClass} value={m.rootPath} placeholder="/" onChange={(e) => setExport(i, { rootPath: e.target.value })} data-testid={`nfs-export-root-${i}`} />
                </label>
                <FolderPicker source={m.source} node={node} value={m.rootPath} onPick={(p) => setExport(i, { rootPath: p })} />
              </div>
              <label className="flex flex-col gap-1 text-sm">{t('export.access')}
                <select className={inputClass} value={m.access} onChange={(e) => setExport(i, { access: e.target.value as Export['access'] })} data-testid={`nfs-export-access-${i}`}>
                  {['read', 'write', 'none'].map((a) => <option key={a} value={a}>{t(`module.options.access.${a}`)}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">{t('export.ipAllow')}
                <input className={inputClass} value={m.ipAllow.join(', ')} placeholder={t('export.ipHint')} onChange={(e) => setExport(i, { ipAllow: csv(e.target.value) })} />
              </label>
              <label className="flex flex-col gap-1 text-sm">{t('export.ipDeny')}
                <input className={inputClass} value={m.ipDeny.join(', ')} onChange={(e) => setExport(i, { ipDeny: csv(e.target.value) })} />
              </label>
              {mapped && (
                <label className="flex flex-col gap-1 text-sm md:col-span-2">{t('export.users')}
                  <input className={inputClass} value={m.users.join(', ')} placeholder={t('export.usersHint')} onChange={(e) => setExport(i, { users: csv(e.target.value) })} />
                </label>
              )}
              {mapped && (
                <label className="flex items-start gap-2 text-sm md:col-span-2">
                  <input type="checkbox" checked={!!m.userFolder} onChange={(e) => setExport(i, { userFolder: e.target.checked })} data-testid={`nfs-export-userfolder-${i}`} />
                  <span>{t('export.userFolder')}<span className="block text-xs text-hud-muted">{t('export.userFolderHint')}</span></span>
                </label>
              )}
              <div className="md:col-span-2"><Button onClick={() => { setExports((cur) => cur.filter((_, j) => j !== i)); touch(); }}>{t('export.remove')}</Button></div>
            </div>
          ))}
          <div><Button onClick={() => { setExports((cur) => [...cur, { ...blank(), name: cur.length ? `export${cur.length + 1}` : 'data' }]); touch(); }} data-testid="nfs-export-add">{t('export.add')}</Button></div>
        </div>
      </HudPanel>
      <div className="flex items-center gap-2">
        <Button onClick={() => void runCheck()} disabled={invalid}>{t('settings.check')}</Button>
        {check && <span role="status" className={`text-sm ${check.ok ? 'text-hud-ok' : 'text-hud-danger'}`}>{check.ok ? t('settings.checkOk') : check.problems.map((p) => t(`errors.${p}`, { defaultValue: p })).join(' · ')}</span>}
      </div>
      {err && <p className="text-sm text-hud-danger" role="alert">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('settings.cancel')}</Button>
        <Button variant="primary" type="submit" disabled={invalid || saving} data-testid="nfs-save">{t('settings.save')}</Button>
      </div>
    </form>
  );
}
