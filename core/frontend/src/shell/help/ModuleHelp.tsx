import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '../../components/ui';
import { Markdown } from '../../components/Markdown';
import { tm } from '../../i18n';
import type { ModuleUi } from '../../registry';
import { Reference } from './Reference';

/** Panneau d'aide d'un module : guide rédigé (`help/{fr,en}.md`) puis référence générée depuis son manifeste. */
export function ModuleHelp({ ui, onClose, className = '' }: { ui: ModuleUi; onClose: () => void; className?: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith('en') ? 'en' : 'fr';
  const [guide, setGuide] = useState<{ text?: string; failed?: boolean }>({});
  const load = ui.help[lang] ?? ui.help.fr ?? ui.help.en;
  const name = tm(ui.id, ui.manifest.name, ui.id);

  useEffect(() => {
    let live = true;
    setGuide({});
    load?.().then((text) => { if (live) setGuide({ text }); }, () => { if (live) setGuide({ failed: true }); });
    return () => { live = false; };
  }, [load]);

  return (
    <aside aria-label={t('moduleHelp.title', { name })} data-testid="module-help"
      className={`z-10 flex min-h-0 flex-col border-hud-border bg-hud-bg ${className}`}
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div className="flex shrink-0 items-center gap-2 border-b border-hud-border px-3 py-1">
        <h3 className="hud-label min-w-0 flex-1 truncate">{t('moduleHelp.title', { name })}</h3>
        <IconButton icon="x" label={t('moduleHelp.close')} data-testid="module-help-close" onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 select-text overflow-auto p-3" tabIndex={0}>
        {guide.failed && <p role="alert" className="text-sm text-hud-danger">{t('moduleHelp.loadError')}</p>}
        {!guide.failed && guide.text === undefined && <p className="text-sm text-hud-muted">{t('common.loading')}</p>}
        {guide.text !== undefined && <Markdown>{guide.text}</Markdown>}
        <Reference moduleId={ui.id} manifest={ui.manifest} lang={lang} />
      </div>
    </aside>
  );
}
