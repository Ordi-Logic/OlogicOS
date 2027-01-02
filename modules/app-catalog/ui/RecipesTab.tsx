import { useRef, useState } from 'react';
import { apiFetch, Button, inputClass, Modal, useConfirm } from '@ologicos/sdk';
import { API, errCode, text, useActions, type AppDetail, type AppEntry } from './api';
import { Alert, Badge, Field, useErrText, useT } from './common';
import { exportDoc, importDoc, toDoc } from './editor/model';

function download(name: string, content: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

/** Point de départ : page blanche, ou copie d'une recette existante. */
function StartDialog({ apps, onBlank, onCopy, onClose, pending }: { apps: AppEntry[]; onBlank: () => void; onCopy: (id: string) => void; onClose: () => void; pending: boolean }) {
  const { t, i18n } = useT();
  const [id, setId] = useState('');
  return (
    <Modal title={t('start.title')} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2"><p className="text-sm">{t('start.blankHint')}</p><Button variant="primary" className="self-start" onClick={onBlank}>{t('start.blank')}</Button></div>
        <div className="flex flex-col gap-2 border-t border-hud-border pt-3">
          <Field label={t('start.copy')} hint={t('start.copyHint')}><select className={inputClass} value={id} onChange={(e) => setId(e.target.value)}><option value="" />{apps.map((a) => <option key={a.id} value={a.id}>{text(a.name, i18n.language)} — {t(`source.${a.source}`)}</option>)}</select></Field>
          <Button className="self-start" disabled={!id || pending} onClick={() => onCopy(id)}>{t('start.copyButton')}</Button>
        </div>
      </div>
    </Modal>
  );
}

export function RecipesTab({ apps, onNew, onEdit, onDuplicate, duplicating }: { apps: AppEntry[]; onNew: () => void; onEdit: (id: string) => void; onDuplicate: (id: string) => void; duplicating: boolean }) {
  const { confirm, dialog } = useConfirm();
  const { t, i18n } = useT(); const errText = useErrText();
  const { remove, save } = useActions();
  const [start, setStart] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const custom = apps.filter((a) => a.source === 'custom');
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    try {
      if (f.size > 262_144) throw new Error('IMPORT_INVALID');
      const e = await save.mutateAsync({ id: null, rev: null, doc: importDoc(await f.text()) });
      onEdit(e.id);
    } catch (e) { const c = errCode(e); setError(c === 'generic' ? 'IMPORT_INVALID' : c); }
  };
  const doExport = async (a: AppEntry) => {
    setError(null);
    try { download(`${a.appId}.json`, exportDoc(toDoc(await apiFetch<AppDetail>(`${API}/recipes/${encodeURIComponent(a.id)}`)))); } catch (e) { setError(errCode(e)); }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 text-sm text-hud-muted">{t('recipes.hint')}</p>
        <Button onClick={() => file.current?.click()}>{t('recipes.import')}</Button>
        <input ref={file} type="file" accept=".json,application/json" aria-label={t('recipes.import')} className="hidden" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
        <Button variant="primary" onClick={() => setStart(true)}>{t('recipes.new')}</Button>
      </div>
      {error && <Alert>{errText(error)}</Alert>}
      {remove.isError && <Alert>{errText(errCode(remove.error))}</Alert>}
      {custom.length === 0 ? <p className="text-sm text-hud-muted">{t('recipes.empty')}</p> : (
        <ul className="flex flex-col gap-2">
          {custom.map((a) => {
            const name = text(a.name, i18n.language);
            return (
              <li key={a.id} data-testid={`recipe-${a.id}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-hud-border bg-hud-surface p-3">
                <div className="min-w-0 flex-1"><p className="truncate font-medium">{name}</p>{a.updatedAt && <p className="text-xs text-hud-muted">{t('recipes.updated', { date: new Date(a.updatedAt).toLocaleString(i18n.language), user: a.updatedBy ?? '—' })}</p>}</div>
                <Badge tone={a.status === 'published' ? 'ok' : 'warn'}>{t(`status.${a.status}`)}</Badge>
                <Button onClick={() => onEdit(a.id)}>{t('card.edit')}</Button>
                <Button disabled={duplicating} onClick={() => onDuplicate(a.id)}>{t('card.duplicate')}</Button>
                <Button onClick={() => void doExport(a)}>{t('recipes.export')}</Button>
                <Button variant="danger" disabled={remove.isPending} onClick={() => void confirm({ message: t('recipes.confirmDelete', { name }), confirmLabel: t('recipes.delete'), danger: true }).then((ok) => { if (ok) remove.mutate(a.id); })}>{t('recipes.delete')}</Button>
              </li>
            );
          })}
        </ul>
      )}
      {start && <StartDialog apps={apps} pending={duplicating} onClose={() => setStart(false)} onBlank={() => { setStart(false); onNew(); }} onCopy={(id) => { setStart(false); onDuplicate(id); }} />}
      {dialog}
    </div>
  );
}
