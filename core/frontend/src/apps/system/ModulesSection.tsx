import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { keys, useModules } from '../../sdk/data';
import { Icon } from '../../components/Icon';
import { inputClass } from '../../components/ui';
import { tm } from '../../i18n';
import { Notice, Section, errText, useSaveSettings, useSettings } from './shared';

/** Modules affichés dans l'interface (lanceur, gestion des instances, bureau, Pocket). Masquer ne désactive rien. */
export default function ModulesSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data } = useSettings();
  const { data: modules = [] } = useModules();
  const save = useSaveSettings();
  const [query, setQuery] = useState('');
  if (!data) return <p className="text-sm text-hud-muted">{t('common.loading')}</p>;

  const hidden = data.settings.modules?.hidden ?? [];
  const toggle = (id: string) => {
    const next = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id];
    save.mutate({ modules: { hidden: next } }, { onSuccess: () => void qc.invalidateQueries({ queryKey: keys.modules }) });
  };
  const q = query.trim().toLowerCase();
  const rows = modules
    .filter((m) => m.status === 'loaded' && m.manifest)
    .map((m) => ({ id: m.id, name: tm(m.id, m.manifest!.name, m.id), icon: m.manifest!.icon }))
    .filter((m) => !q || `${m.name} ${m.id}`.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <Section title={t('system.modules.title')} hint={t('system.modules.hint')}>
      <input type="search" className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('system.modules.search')} aria-label={t('system.modules.search')} />
      {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
      <ul className="flex flex-col gap-1">
        {rows.map((m) => (
          <li key={m.id}>
            <label className="flex items-center gap-2.5 rounded-md border border-hud-border px-3 py-2 text-sm hover:bg-hud-accent/10">
              <Icon name={m.icon} size={16} className="text-hud-primary" />
              <span className={`min-w-0 flex-1 truncate ${hidden.includes(m.id) ? 'text-hud-muted' : ''}`}>{m.name}</span>
              <input type="checkbox" role="switch" aria-label={t('system.modules.show', { name: m.name })} checked={!hidden.includes(m.id)} disabled={save.isPending}
                onChange={() => toggle(m.id)} className="accent-[var(--hud-accent)]" data-testid={`module-visible-${m.id}`} />
            </label>
          </li>
        ))}
      </ul>
    </Section>
  );
}
