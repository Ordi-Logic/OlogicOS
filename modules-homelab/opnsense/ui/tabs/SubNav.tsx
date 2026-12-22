import { useTranslation } from 'react-i18next';

/** Sous-navigation d'un onglet de plugin (boutons, pas de role=tab : l'onglet parent reste le seul tablist). */
export default function SubNav<K extends string>({ plugin, items, value, onChange }: { plugin: string; items: readonly K[]; value: K; onChange: (k: K) => void }) {
  const { t } = useTranslation('mod:opnsense');
  return (
    <nav aria-label={t('crud.sections')} className="flex flex-wrap gap-1">
      {items.map((k) => (
        <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}
          className={`rounded border px-2 py-1 text-xs ${value === k ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted hover:text-hud-text'}`}>{t(`sub.${plugin}.${String(k)}`)}</button>))}
    </nav>
  );
}
