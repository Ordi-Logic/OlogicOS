// Formulaire d'un serveur TFTP : une seule source de fichiers exposée (lecture seule par défaut). Aucun secret dans cette configuration.
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, HudPanel, inputClass, type SettingsProps, useRunOnDraft } from '@ologicos/sdk';
import { base } from './api';

type Kind = 'text' | 'number' | 'boolean';
interface Field { key: string; kind: Kind; default?: string | number | boolean }
const F = (key: string, kind: Kind = 'text', o: Partial<Field> = {}): Field => ({ key, kind, ...o });
const SECTIONS: { id: string; fields: Field[] }[] = [
  { id: 'server', fields: [F('port', 'number', { default: 69 }), F('bindAddress'), F('publicHost'), F('httpBaseUrl')] },
  { id: 'access', fields: [F('ipAllow'), F('ipDeny')] },
  { id: 'limits', fields: [F('maxBlksize', 'number', { default: 1468 }), F('maxWindowsize', 'number', { default: 1 }), F('timeoutSec', 'number', { default: 3 }), F('retries', 'number', { default: 5 }), F('maxSessions', 'number', { default: 32 }), F('maxPerIp', 'number', { default: 4 }), F('maxFileMb', 'number', { default: 512 }), F('allowNetascii', 'boolean', { default: true })] },
];
const PANEL = 'shrink-0 [&>div]:overflow-visible';
interface Src { ref: string; name: string; type: string; access: string }

/** Navigateur de sous-dossiers de la source (choix du dossier racine). La saisie manuelle reste possible. */
function FolderPicker({ source, node, value, onPick }: { source: string; node: string; value: string; onPick: (p: string) => void }) {
  const { t } = useTranslation('mod:tftp-server');
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState('');
  const [dirs, setDirs] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || !source) return undefined;
    let live = true;
    apiFetch<{ dirs: string[] }>(`${base}/browse?source=${encodeURIComponent(source)}&node=${encodeURIComponent(node)}&path=${encodeURIComponent(path)}`)
      .then((r) => { if (live) { setDirs(r.dirs); setFailed(false); } }).catch(() => { if (live) { setDirs([]); setFailed(true); } });
    return () => { live = false; };
  }, [open, source, node, path]);
  const parent = path.split('/').slice(0, -1).join('/');
  if (!open) return <div><Button onClick={() => { setPath(value.replace(/^\/+|\/+$/g, '')); setOpen(true); }} disabled={!source}>{t('settings.browse')}</Button></div>;
  return (
    <div className="flex flex-col gap-1 rounded-md border border-hud-border p-2" data-testid="tftp-folder-picker">
      <span className="font-mono text-xs text-hud-muted">/{path}</span>
      {failed && <span className="text-xs text-hud-danger">{t('settings.browseFail')}</span>}
      <ul className="max-h-40 overflow-auto">
        {path && <li><button type="button" className="text-hud-primary" onClick={() => setPath(parent)}>.. {t('settings.up')}</button></li>}
        {dirs.map((d) => <li key={d}><button type="button" className="text-hud-primary" onClick={() => setPath(path ? `${path}/${d}` : d)}>{d}</button></li>)}
        {!failed && dirs.length === 0 && <li className="text-xs text-hud-muted">{t('settings.noDirs')}</li>}
      </ul>
      <div className="flex gap-2"><Button onClick={() => { onPick(path); setOpen(false); }}>{t('settings.pick')}</Button><Button onClick={() => setOpen(false)}>{t('settings.close')}</Button></div>
    </div>
  );
}

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:tftp-server');
  const c = instance?.config ?? defaults?.config ?? {};
  const [name, setName] = useState(instance?.name ?? defaults?.name ?? '');
  const [values, setValues] = useState<Record<string, string | boolean>>(() => Object.fromEntries(
    Object.entries(c).filter(([k]) => !['source'].includes(k)).map(([k, v]) => [k, typeof v === 'boolean' ? v : String(v)]),
  ));
  const [source, setSource] = useState(String(c.source ?? ''));
  const [sources, setSources] = useState<Src[]>([]);
  const [check, setCheck] = useState<{ ok: boolean; problems: string[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const draftNode = useRunOnDraft();
  const node = instance ? (instance.satelliteId ?? '') : (draftNode ?? '');

  useEffect(() => {
    apiFetch<{ sources: Src[] }>(`${base}/sources?node=${encodeURIComponent(node)}`).then((r) => setSources(r.sources)).catch(() => setSources([]));
  }, [node]);

  const touch = () => setCheck(null);
  const set = (k: string, v: string | boolean) => { setValues((cur) => ({ ...cur, [k]: v })); touch(); };
  const valueOf = (f: Field) => values[f.key] ?? (f.default !== undefined ? (typeof f.default === 'boolean' ? f.default : String(f.default)) : f.kind === 'boolean' ? false : '');
  const readOnly = values.readOnly === undefined ? true : values.readOnly === true;
  const invalid = !name.trim() || !source;
  const describe = (e: unknown) => (e instanceof ApiError ? [e.message, ...e.details].join(' — ') : t('errors.FAILED'));

  const config = () => {
    const out: Record<string, unknown> = { source, readOnly, rootPath: String(values.rootPath ?? '').trim() };
    for (const f of SECTIONS.flatMap((s) => s.fields)) {
      const v = valueOf(f);
      if (f.kind === 'boolean') { out[f.key] = v === true; continue; }
      const s = String(v);
      if (f.kind === 'number') { if (s.trim()) out[f.key] = Number(s); continue; }
      if (s.trim() || instance) out[f.key] = s.trim();
    }
    return out;
  };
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
    const label = t(`module.fields.${f.key}`);
    if (f.kind === 'boolean') return <label key={f.key} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={valueOf(f) === true} onChange={(e) => set(f.key, e.target.checked)} data-testid={`tftp-field-${f.key}`} />{label}</label>;
    return (
      <label key={f.key} className="flex flex-col gap-1 text-sm">{label}
        <input className={inputClass} type={f.kind === 'number' ? 'number' : 'text'} value={String(valueOf(f))} autoComplete="off" data-testid={`tftp-field-${f.key}`}
          placeholder={t(`settings.hints.${f.key}`, { defaultValue: '' })} onChange={(e) => set(f.key, e.target.value)} />
      </label>
    );
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 p-1" aria-label={t('settings.title')}>
      <label className="flex flex-col gap-1 text-sm">{t('settings.name')} *
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} data-testid="tftp-field-name" />
      </label>
      <HudPanel title={t('settings.sections.source')} collapsible defaultOpen className={PANEL}>
        <div className="flex flex-col gap-2" data-testid="tftp-section-source">
          <p className="text-xs text-hud-muted">{t('settings.sourceHint')}</p>
          <label className="flex flex-col gap-1 text-sm">{t('module.fields.source')} *
            <select className={inputClass} value={source} onChange={(e) => { setSource(e.target.value); touch(); }} data-testid="tftp-field-source">
              <option value="">{t('settings.pickSource')}</option>
              {sources.map((s) => <option key={s.ref} value={s.ref}>{s.name} ({s.type}) — {t(`settings.access.${s.access}`)}</option>)}
              {source && !sources.some((s) => s.ref === source) && <option value={source}>{source}</option>}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">{t('module.fields.rootPath')}
            <input className={inputClass} value={String(values.rootPath ?? '')} placeholder="/" onChange={(e) => set('rootPath', e.target.value)} data-testid="tftp-field-rootPath" />
          </label>
          <FolderPicker source={source} node={node} value={String(values.rootPath ?? '')} onPick={(p) => set('rootPath', p)} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={readOnly} onChange={(e) => set('readOnly', e.target.checked)} data-testid="tftp-field-readOnly" />{t('module.fields.readOnly')}</label>
          {!readOnly && <p className="text-xs text-hud-warn" role="status">{t('settings.writeWarning')}</p>}
        </div>
      </HudPanel>
      {SECTIONS.map((s) => (
        <HudPanel key={s.id} title={t(`settings.sections.${s.id}`)} collapsible defaultOpen={false} className={PANEL}>
          <div className="flex flex-col gap-2" data-testid={`tftp-section-${s.id}`}>
            {s.id === 'access' && <p className="text-xs text-hud-muted">{t('settings.accessHint')}</p>}
            {s.id === 'server' && <p className="text-xs text-hud-muted">{t('settings.serverHint')}</p>}
            {s.fields.map(control)}
          </div>
        </HudPanel>
      ))}
      <div className="flex items-center gap-2">
        <Button onClick={() => void runCheck()} disabled={invalid}>{t('settings.check')}</Button>
        {check && <span role="status" className={`text-sm ${check.ok ? 'text-hud-ok' : 'text-hud-danger'}`}>{check.ok ? t('settings.checkOk') : check.problems.map((p) => t(`errors.${p}`, { defaultValue: p })).join(' · ')}</span>}
      </div>
      {err && <p className="text-sm text-hud-danger" role="alert">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('settings.cancel')}</Button>
        <Button variant="primary" type="submit" disabled={invalid || saving} data-testid="tftp-save">{t('settings.save')}</Button>
      </div>
    </form>
  );
}
