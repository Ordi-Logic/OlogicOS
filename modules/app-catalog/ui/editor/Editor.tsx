import { useEffect, useMemo, useState } from 'react';
import { Button, useWorkspaceCloseGuard, useConfirm } from '@ologicos/sdk';
import { errCode, MODULE_ID, text, useActions, useLinkableModules, type AppDetail, type RecipeDoc } from '../api';
import { Alert, Badge, useErrText, useT } from '../common';
import { General } from './General';
import { InstanceStep } from './InstanceStep';
import { EMPTY, guessMap, STEPS, toDoc, variables, type Step } from './model';
import { Params } from './Params';
import { Platforms } from './Platforms';
import { Review } from './Review';

/** Éditeur de recette en étapes. `entry` absent = nouvelle recette ; elle n'existe côté serveur qu'au premier enregistrement. */
export function Editor({ entry, categories, onClose }: { entry: AppDetail | null; categories: string[]; onClose: () => void }) {
  const { confirm, dialog } = useConfirm();
  const { t, i18n } = useT(); const errText = useErrText(); const lng = i18n.language;
  const [saved, setSaved] = useState<{ id: string; rev: number } | null>(entry ? { id: entry.id, rev: entry.rev ?? 1 } : null);
  const [doc, setDoc] = useState<RecipeDoc>(() => (entry ? toDoc(entry) : EMPTY));
  const [base, setBase] = useState(() => JSON.stringify(doc));
  const [step, setStep] = useState<Step>('general');
  const [notice, setNotice] = useState(false);
  const { save, validate } = useActions();
  const modules = useLinkableModules().data ?? [];
  const dirty = JSON.stringify(doc) !== base;
  useWorkspaceCloseGuard(MODULE_ID, dirty ? t('editor.leave') : null);
  const vars = useMemo(() => variables(doc.recipe, { name: t('var.name'), host: t('var.host') }, lng), [doc.recipe, lng]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<RecipeDoc>) => { setNotice(false); setDoc((d) => ({ ...d, ...p })); };
  const check = () => validate.mutate({ moduleId: doc.moduleId, recipe: doc.recipe });
  useEffect(() => { if (step === 'review') check(); }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
  const link = (moduleId: string | null) => {
    const m = modules.find((x) => x.moduleId === moduleId);
    // Les champs d'un autre module n'ont pas de sens ici : la correspondance est proposée à nouveau.
    const map = m && !m.singleton ? guessMap(m.fields, doc.recipe) : {};
    const { instanceMap: _o, ...rest } = doc.recipe;
    set({ moduleId, recipe: Object.keys(map).length ? { ...rest, instanceMap: map } : rest });
  };
  const store = (status: RecipeDoc['status']) => save.mutate({ id: saved?.id ?? null, rev: saved?.rev ?? null, doc: { ...doc, status } }, {
    onSuccess: (e) => { const next = toDoc(e); setSaved({ id: e.id, rev: e.rev! }); setDoc(next); setBase(JSON.stringify(next)); setNotice(true); },
    onError: () => { if (status === 'published') { if (step === 'review') check(); else setStep('review'); } },
  });
  const leave = () => { if (!dirty) onClose(); else void confirm({ message: t('editor.leave'), danger: true }).then((ok) => { if (ok) onClose(); }); };
  const i = STEPS.indexOf(step);
  const named = !!(doc.name.fr.trim() || doc.name.en.trim());
  return (
    <section aria-label={t('editor.title')} className="flex h-full min-h-0 flex-col gap-3">
      <header className="flex flex-wrap items-center gap-2">
        <Button onClick={leave}>{t('editor.back')}</Button>
        <h2 className="min-w-0 flex-1 truncate font-medium">{text(doc.name, lng) || doc.name.fr || doc.name.en || t('editor.untitled')}</h2>
        <Badge tone={doc.status === 'published' ? 'ok' : 'warn'}>{t(`status.${doc.status}`)}</Badge>
        {dirty && <Badge tone="accent">{t('editor.unsaved')}</Badge>}
        <Button disabled={!named || save.isPending} onClick={() => store('draft')}>{t(doc.status === 'published' ? 'editor.unpublish' : 'editor.saveDraft')}</Button>
        <Button variant="primary" disabled={!named || save.isPending || (doc.status === 'published' && !dirty)} onClick={() => store('published')}>{t(doc.status === 'published' ? 'editor.savePublished' : 'editor.publish')}</Button>
      </header>
      {save.isError && <Alert>{errText(errCode(save.error))}</Alert>}
      {notice && !dirty && <p role="status" className="text-xs text-hud-ok">{t(doc.status === 'published' ? 'editor.publishedOk' : 'editor.savedOk')}</p>}
      <nav aria-label={t('editor.steps')}><ol className="flex flex-wrap gap-1">
        {STEPS.map((s, n) => <li key={s}><button type="button" aria-current={s === step ? 'step' : undefined} onClick={() => setStep(s)} className={`rounded-md border px-3 py-1 text-sm ${s === step ? 'border-hud-accent bg-hud-accent/10 text-hud-primary' : 'border-hud-border text-hud-muted hover:text-hud-text'}`}>{n + 1}. {t(`editor.step.${s}`)}</button></li>)}
      </ol></nav>
      <div className="min-h-0 flex-1 overflow-auto pr-1">
        {step === 'general' && <General doc={doc} set={set} modules={modules} categories={categories} vars={vars} onLink={link} />}
        {step === 'params' && <Params recipe={doc.recipe} onChange={(recipe) => set({ recipe })} />}
        {step === 'platforms' && <Platforms recipe={doc.recipe} vars={vars} onChange={(recipe) => set({ recipe })} />}
        {step === 'instance' && <InstanceStep doc={doc} module={modules.find((m) => m.moduleId === doc.moduleId)} vars={vars} onChange={(recipe) => set({ recipe })} />}
        {step === 'review' && <Review result={validate.data} pending={validate.isPending} onGo={setStep} onRefresh={check} />}
      </div>
      <footer className="flex justify-between border-t border-hud-border pt-2">
        <Button disabled={i === 0} onClick={() => setStep(STEPS[i - 1]!)}>{t('editor.previous')}</Button>
        <Button disabled={i === STEPS.length - 1} onClick={() => setStep(STEPS[i + 1]!)}>{t('editor.next')}</Button>
      </footer>
      {dialog}
    </section>
  );
}
