import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import { api, MODULE_ID, useLoad, useReportInstance } from './api';
import Archives from './Archives';
import Builder, { emptyTemplate } from './Builder';
import Library from './Library';
import type { Lang, Template, TemplateInput } from './types';

type Tab = 'library' | 'builder' | 'archives';

/** Application complète : Bibliothèque · Constructeur · Archives. */
export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t, i18n } = useTranslation('mod:report-builder');
  const lang: Lang = i18n.language?.startsWith('en') ? 'en' : 'fr';
  const inst = useReportInstance(initialInstanceId);
  const [tab, setTab] = useState<Tab>('library');
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ editing: Template | null; seed: TemplateInput } | null>(null);
  const templates = useLoad(inst?.id, api.templates);

  // Ouverture depuis le widget : `prompt` = "archive:<id>".
  useWorkspaceHandoff(MODULE_ID, (h) => {
    const m = /^archive:([A-Za-z0-9_-]{1,64})$/.exec(h.prompt ?? '');
    if (m) { setSelected(m[1]); setTab('archives'); }
  });

  if (!inst) return <p className="p-4 text-hud-muted" data-testid="rb-no-instance">{t('noInstance')}</p>;
  const tabs: { id: Tab; label: string }[] = [{ id: 'library', label: t('tabs.library') }, { id: 'builder', label: t('tabs.builder') }, { id: 'archives', label: t('tabs.archives') }];
  const edit = (tpl: Template | null, seed?: TemplateInput) => {
    // Champs gérés par le serveur : les renvoyer ferait refuser l'aperçu et l'enregistrement (validation stricte, 400).
    const { id, updatedAt, createdAt, createdBy, ...rest } = (tpl ?? {}) as Template & { createdAt?: string; createdBy?: string | null }; void id; void updatedAt; void createdAt; void createdBy;
    setDraft({ editing: tpl, seed: tpl ? (rest as TemplateInput) : seed ?? emptyTemplate() }); setTab('builder');
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3 text-hud-text" data-testid="rb-workspace">
      <div role="tablist" aria-label={t('module.name')} className="flex gap-1 border-b border-hud-border">
        {tabs.map((x) => (
          <button key={x.id} role="tab" type="button" aria-selected={tab === x.id} onClick={() => setTab(x.id)}
            className={`px-3 py-1.5 text-sm ${tab === x.id ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`}>{x.label}</button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden" role="tabpanel">
        {tab === 'library' && <Library instanceId={inst.id} templates={templates.data ?? []} lang={lang} reload={() => void templates.reload()} onEdit={edit} onNew={() => edit(null)} onGenerated={(id) => { setSelected(id); setTab('archives'); }} />}
        {tab === 'builder' && (draft
          ? <Builder key={draft.editing?.id ?? 'new'} instanceId={inst.id} initial={draft.seed} editing={draft.editing} lang={lang} onCancel={() => { setDraft(null); setTab('library'); }} onSaved={() => { setDraft(null); void templates.reload(); setTab('library'); }} />
          : <div className="p-4 text-sm text-hud-muted"><p>{t('builder.none')}</p><button type="button" className="mt-2 text-hud-accent underline" onClick={() => edit(null)}>{t('library.new')}</button></div>)}
        {tab === 'archives' && <Archives instanceId={inst.id} templates={templates.data ?? []} selectedId={selected} onSelect={setSelected} />}
      </div>
    </div>
  );
}
