// Éditeur de fichiers multi-onglets. Chaque onglet garde son CodeMirror monté (masqué), donc son historique d'annulation.
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, Icon, IconButton, useAuthRole, useWorkspaceCloseGuard, useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import CodeEditor, { type EditorHandle } from './CodeEditor';
import { ConfirmDialog, ConflictDialog, FileDialog } from './Dialogs';
import { decode, encode, type TextFormat } from './lib/eol';
import { PLAIN, detectLanguage, languageNames } from './lib/languages';
import { formatText, kindOf, validate } from './lib/validate';
import { MODULE_ID, base, baseName, parentOf, q, type FileData, type Saved } from './api';

interface Tab {
  id: number;
  /** null = nouveau fichier jamais enregistré. */
  file: { storage: string; path: string; hash: string } | null;
  name: string;
  loading: boolean;
  /** Change à chaque (re)lecture : remonte l'éditeur avec le nouveau contenu. */
  revision: number;
  text: string;
  format: TextFormat;
  access: 'read' | 'write';
  dirty: boolean;
  saving: boolean;
  language: string;
}
type Dialog =
  | { kind: 'open' }
  | { kind: 'saveAs'; id: number }
  | { kind: 'overwrite'; id: number; storage: string; path: string }
  | { kind: 'conflict'; id: number }
  | { kind: 'closeTab'; id: number }
  | { kind: 'reload'; id: number };

let seq = 0;

export default function Workspace(_props: WorkspaceProps) {
  const { t } = useTranslation('mod:file-editor');
  const allowed = useAuthRole(['admin', 'operator']);
  const [tabs, setTabsState] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wrap, setWrap] = useState(false);
  const [cursor, setCursor] = useState<Record<number, [number, number]>>({});
  const editors = useRef(new Map<number, EditorHandle>());
  // Copie synchrone de l'état : les réponses réseau et les raccourcis clavier lisent toujours les onglets courants.
  const list = useRef<Tab[]>([]);
  const setTabs = useCallback((fn: (cur: Tab[]) => Tab[]) => { list.current = fn(list.current); setTabsState(list.current); }, []);
  const patch = useCallback((id: number, p: Partial<Tab>) => setTabs((cur) => cur.map((x) => (x.id === id ? { ...x, ...p } : x))), [setTabs]);

  const describe = useCallback((e: unknown) => {
    const code = e instanceof ApiError ? e.message : 'FAILED';
    return t(`errors.${code}`, { defaultValue: code });
  }, [t]);

  const drop = useCallback((id: number) => {
    const i = list.current.findIndex((x) => x.id === id);
    if (i < 0) return;
    setTabs((cur) => cur.filter((x) => x.id !== id));
    setActiveId((cur) => (cur === id ? (list.current[Math.min(i, list.current.length - 1)]?.id ?? null) : cur));
  }, [setTabs]);

  const load = useCallback(async (id: number, storage: string, path: string) => {
    setError(null); setNotice(null);
    try {
      const r = await apiFetch<FileData>(`${base}/fs/file?${q({ storage, path })}`);
      const { text, ...format } = decode(r.content);
      patch(id, { loading: false, revision: ++seq, text, format, access: r.access, dirty: false, file: { storage, path, hash: r.hash } });
    } catch (e) {
      setError(`${baseName(path)} : ${describe(e)}`);
      // Première ouverture : l'onglet vide disparaît. Rechargement raté : le contenu affiché est conservé.
      if (list.current.find((x) => x.id === id)?.loading) drop(id);
    }
  }, [patch, drop, describe]);

  const openFile = useCallback((storage: string, path: string) => {
    setDialog(null);
    const existing = list.current.find((x) => x.file?.storage === storage && x.file.path === path);
    if (existing) { setActiveId(existing.id); return; }
    const id = ++seq;
    const name = baseName(path);
    setTabs((cur) => [...cur, { id, name, file: { storage, path, hash: '' }, loading: true, revision: 0, text: '', format: { bom: false, crlf: false }, access: 'read', dirty: false, saving: false, language: detectLanguage(name) }]);
    setActiveId(id);
    void load(id, storage, path);
  }, [setTabs, load]);

  useWorkspaceHandoff(MODULE_ID, (h) => { if (h.file && allowed) openFile(h.file.storage, h.file.path); });

  const anyDirty = tabs.some((x) => x.dirty);
  useWorkspaceCloseGuard(MODULE_ID, anyDirty ? t('unsavedWindow') : null);

  const newFile = () => {
    const id = ++seq;
    setTabs((cur) => [...cur, { id, name: t('untitled'), file: null, loading: false, revision: id, text: '', format: { bom: false, crlf: false }, access: 'write', dirty: false, saving: false, language: PLAIN }]);
    setActiveId(id);
  };

  const write = useCallback(async (id: number, target: { storage: string; path: string }, how: { baseHash: string } | { create: true } | { force: true }) => {
    const tab = list.current.find((x) => x.id === id);
    const editor = editors.current.get(id);
    if (!tab || !editor || tab.saving) return;
    setDialog(null); setError(null); setNotice(null);
    if (list.current.some((x) => x.id !== id && x.file?.storage === target.storage && x.file.path === target.path)) { setError(t('errors.ALREADY_OPEN')); return; }
    const text = editor.text();
    patch(id, { saving: true });
    try {
      const r = await apiFetch<Saved>(`${base}/fs/file`, { method: 'PUT', json: { ...target, content: encode(text, tab.format), ...how } });
      const name = baseName(target.path);
      const renamed = name !== tab.name || !tab.file;
      patch(id, { saving: false, name, access: r.access, file: { ...target, hash: r.hash }, ...(renamed ? { language: detectLanguage(name) } : {}) });
      editor.markSaved(text);
      const kind = kindOf(renamed ? detectLanguage(name) : tab.language);
      setNotice(kind && validate(kind, text, name).length ? t('savedInvalid', { name }) : t('saved', { name }));
    } catch (e) {
      patch(id, { saving: false });
      const code = e instanceof ApiError ? e.message : '';
      if (code === 'CONFLICT') setDialog({ kind: 'conflict', id });
      else if (code === 'EXISTS' && 'create' in how) setDialog({ kind: 'overwrite', id, ...target });
      else setError(describe(e));
    }
  }, [patch, describe, t]);

  const save = useCallback((id: number) => {
    const tab = list.current.find((x) => x.id === id);
    if (!tab || tab.loading) return;
    if (!tab.file) { setDialog({ kind: 'saveAs', id }); return; }
    if (tab.access !== 'write') { setError(t('errors.READ_ONLY')); return; }
    void write(id, { storage: tab.file.storage, path: tab.file.path }, { baseHash: tab.file.hash });
  }, [write, t]);

  const reload = (id: number) => {
    const tab = list.current.find((x) => x.id === id);
    setDialog(null);
    if (tab?.file) void load(id, tab.file.storage, tab.file.path);
  };
  const close = (id: number) => { setDialog(null); editors.current.delete(id); drop(id); };

  const active = tabs.find((x) => x.id === activeId) ?? null;
  const kind = active ? kindOf(active.language) : null;
  const format = () => {
    if (!active || !kind) return;
    const editor = editors.current.get(active.id);
    if (!editor) return;
    setError(null); setNotice(null);
    try {
      const before = editor.text();
      const after = formatText(kind, before, active.name);
      if (after !== before) editor.replaceAll(after);
    } catch { setError(t('errors.FORMAT')); }
  };

  if (!allowed) return <p className="p-4 text-sm text-hud-muted" role="alert">{t('forbidden')}</p>;

  const target = dialog && 'id' in dialog ? tabs.find((x) => x.id === dialog.id) : undefined;
  const ready = !!active && !active.loading;
  const pos = active ? cursor[active.id] ?? [1, 1] : null;
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col text-hud-text" data-testid="fe-workspace">
      <div className="flex flex-wrap items-center gap-1 border-b border-hud-border px-2 py-1">
        <Button onClick={() => setDialog({ kind: 'open' })} data-testid="fe-open"><Icon name="folder" size={14} />{t('actions.open')}</Button>
        <Button onClick={newFile} data-testid="fe-new"><Icon name="plus" size={14} />{t('actions.new')}</Button>
        <Button onClick={() => active && save(active.id)} disabled={!ready || active.saving || active.access !== 'write' || (!!active.file && !active.dirty)} data-testid="fe-save"><Icon name="check" size={14} />{t('actions.save')}</Button>
        <Button onClick={() => active && setDialog({ kind: 'saveAs', id: active.id })} disabled={!ready || active.saving} data-testid="fe-save-as">{t('actions.saveAs')}</Button>
        <Button onClick={() => active && (active.dirty ? setDialog({ kind: 'reload', id: active.id }) : reload(active.id))} disabled={!ready || !active.file || active.saving} data-testid="fe-reload"><Icon name="refresh" size={14} />{t('actions.reload')}</Button>
        {kind && <Button onClick={format} disabled={!ready || active?.access !== 'write'} data-testid="fe-format">{t('actions.format')}</Button>}
        <span className="flex-1" />
        <Button onClick={() => setWrap((v) => !v)} aria-pressed={wrap}>{t('actions.wrap')}</Button>
      </div>
      {!!tabs.length && (
        <div role="tablist" aria-label={t('tabs')} className="flex shrink-0 gap-px overflow-x-auto border-b border-hud-border">
          {tabs.map((x) => (
            <div key={x.id} data-testid="fe-tab" data-name={x.name} data-dirty={x.dirty}
              className={`flex max-w-56 shrink-0 items-center gap-1 border-b-2 pl-3 pr-1 text-xs ${x.id === activeId ? 'border-hud-accent bg-hud-accent/15 text-hud-primary' : 'border-transparent text-hud-muted hover:bg-hud-accent/10'}`}>
              <button type="button" role="tab" aria-selected={x.id === activeId} title={x.file?.path ?? x.name} className="min-w-0 truncate py-1.5" onClick={() => setActiveId(x.id)}>{x.name}</button>
              {x.dirty && <span className="h-2 w-2 shrink-0 rounded-full bg-hud-warn" role="img" aria-label={t('modified')} />}
              <IconButton icon="x" label={t('actions.closeTab', { name: x.name })} onClick={() => (x.dirty ? setDialog({ kind: 'closeTab', id: x.id }) : close(x.id))} />
            </div>
          ))}
        </div>
      )}
      {error && (
        <p className="flex items-center justify-between gap-2 border-b border-hud-danger bg-hud-danger/10 px-3 py-1 text-xs text-hud-danger" role="alert">
          {error}<IconButton icon="x" label={t('close')} onClick={() => setError(null)} />
        </p>
      )}
      <div className="relative min-h-0 flex-1">
        {!tabs.length && <p className="grid h-full place-items-center p-6 text-center text-sm text-hud-muted">{t('empty')}</p>}
        {tabs.map((x) => (
          <div key={x.id} role="tabpanel" hidden={x.id !== activeId} className="absolute inset-0">
            {x.loading
              ? <p className="p-4 text-sm text-hud-muted">{t('loading')}</p>
              : <CodeEditor key={x.revision} ref={(h) => { if (h) editors.current.set(x.id, h); }}
                  filename={x.name} initialText={x.text} language={x.language} readOnly={x.access !== 'write'} wrap={wrap}
                  onDirty={(dirty) => patch(x.id, { dirty })}
                  onCursor={(line, col) => setCursor((cur) => ({ ...cur, [x.id]: [line, col] }))}
                  onSave={() => save(x.id)} />}
          </div>
        ))}
      </div>
      {active && ready && (
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-hud-border px-3 py-1 text-[11px] text-hud-muted" data-testid="fe-status">
          <label className="flex items-center gap-1">{t('status.language')}
            <select className="rounded border border-hud-border bg-hud-surface-strong px-1 text-hud-text" value={active.language} onChange={(e) => patch(active.id, { language: e.target.value })} data-testid="fe-language">
              <option value={PLAIN}>{t('status.plain')}</option>
              {languageNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          {pos && <span>{t('status.position', { line: pos[0], col: pos[1] })}</span>}
          <span>UTF-8{active.format.bom ? ' BOM' : ''}</span>
          <span>{active.format.crlf ? 'CRLF' : 'LF'}</span>
          {active.access !== 'write' && <span className="rounded border border-hud-warn px-1.5 text-hud-warn">{t('status.readOnly')}</span>}
          <span className="flex-1" />
          {notice && <span className="text-hud-ok" role="status" data-testid="fe-notice">{notice}</span>}
        </div>
      )}
      {dialog?.kind === 'open' && <FileDialog mode="open" initial={active?.file ? { storage: active.file.storage, path: parentOf(active.file.path) } : null} onPick={openFile} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'saveAs' && target && <FileDialog mode="save" initialName={target.file ? target.name : ''} initial={target.file ? { storage: target.file.storage, path: parentOf(target.file.path) } : null} onPick={(storage, path) => void write(target.id, { storage, path }, { create: true })} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'overwrite' && <ConfirmDialog title={t('overwrite.title')} message={t('overwrite.message', { name: baseName(dialog.path) })} confirm={t('overwrite.confirm')} onClose={() => setDialog(null)} onConfirm={() => void write(dialog.id, { storage: dialog.storage, path: dialog.path }, { force: true })} />}
      {dialog?.kind === 'conflict' && target?.file && <ConflictDialog name={target.name} onClose={() => setDialog(null)} onReload={() => reload(target.id)} onOverwrite={() => void write(target.id, { storage: target.file!.storage, path: target.file!.path }, { force: true })} />}
      {dialog?.kind === 'closeTab' && target && <ConfirmDialog title={t('discard.title')} message={t('discard.close', { name: target.name })} confirm={t('discard.confirm')} onClose={() => setDialog(null)} onConfirm={() => close(target.id)} />}
      {dialog?.kind === 'reload' && target && <ConfirmDialog title={t('discard.title')} message={t('discard.reload', { name: target.name })} confirm={t('discard.confirm')} onClose={() => setDialog(null)} onConfirm={() => reload(target.id)} />}
    </div>
  );
}
