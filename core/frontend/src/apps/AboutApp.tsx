import { useTranslation } from 'react-i18next';
import pkg from '../../package.json';

export default function AboutApp() {
  const { t } = useTranslation();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <img src="/logo-ologicos.svg" alt="" aria-hidden="true" className="h-16 w-auto" />
      <h2 className="text-lg font-semibold tracking-[0.3em] text-hud-primary">{t('app.name')}</h2>
      <p className="text-sm text-hud-muted">{t('app.byline')}</p>
      <p className="max-w-sm text-sm text-hud-primary">{t('about.description')}</p>
      <a
        href="https://www.buymeacoffee.com/ordilogicW"
        target="_blank"
        rel="noopener noreferrer"
        className="mt-1 inline-flex items-center gap-2 rounded border border-hud-accent px-4 py-1.5 text-sm text-hud-primary transition hover:bg-hud-surface hover:shadow-hud-glow"
      >
        <span aria-hidden="true">☕</span>
        {t('about.coffee')}
      </a>
      <p className="hud-label">{t('about.version', { version: pkg.version })}</p>
      <p className="text-xs text-hud-muted">{t('about.copyright', { publisher: t('app.publisher') })}</p>
    </div>
  );
}
