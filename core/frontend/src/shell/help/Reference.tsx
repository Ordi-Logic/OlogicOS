import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { tm } from '../../i18n';
import type { FieldDef, Locale, Manifest } from '../../types';

function Section({ title, children }: { title: string; children: ReactNode[] }) {
  if (children.length === 0) return null;
  return (
    <details className="mt-2 rounded-md border border-hud-border">
      <summary className="cursor-pointer px-2 py-1.5 text-sm font-semibold">{title} ({children.length})</summary>
      <ul className="flex flex-col gap-2 border-t border-hud-border p-2 text-xs">{children}</ul>
    </details>
  );
}

const Tag = ({ children, tone = 'text-hud-muted' }: { children: ReactNode; tone?: string }) => (
  <span className={`rounded border border-hud-border px-1 text-[10px] uppercase tracking-wide ${tone}`}>{children}</span>
);

/** Partie « Référence » de l'aide, entièrement déduite du manifeste : elle ne peut pas être périmée. */
export function Reference({ moduleId, manifest, lang }: { moduleId: string; manifest: Manifest; lang: Locale }) {
  const { t } = useTranslation();

  const details = (f: FieldDef) => [
    f.options?.length ? t('moduleHelp.options', { value: f.options.join(', ') }) : null,
    f.min !== undefined && f.max !== undefined ? t('moduleHelp.range', { min: f.min, max: f.max })
      : f.min !== undefined ? t('moduleHelp.min', { min: f.min })
        : f.max !== undefined ? t('moduleHelp.max', { max: f.max }) : null,
    f.default !== undefined && f.default !== '' && f.type !== 'secret'
      ? t('moduleHelp.default', { value: typeof f.default === 'boolean' ? t(f.default ? 'moduleHelp.yes' : 'moduleHelp.no') : String(f.default) }) : null,
  ].filter(Boolean).join(' · ');

  const fields = manifest.instanceConfig.schema.map((f) => (
    <li key={f.key}>
      <span className="font-medium">{tm(moduleId, f.label, f.key)}</span>{' '}
      {f.required && <Tag tone="text-hud-warn">{t('moduleHelp.required')}</Tag>}{' '}
      {(f.type === 'secret' || f.encrypted) && <Tag>{t('moduleHelp.secret')}</Tag>}
      <span className="block text-hud-muted">{details(f)}</span>
    </li>
  ));

  const slots = (manifest.instanceConfig.credentialSlots ?? []).map((s) => <li key={s.id}>{s.label[lang]}</li>);

  const alerts = (manifest.alertDefinitions ?? []).map((a) => (
    <li key={a.eventKey}>
      <span className="font-medium">{a.label[lang]}</span>{' '}
      {a.defaultSeverity && <Tag>{t(`moduleHelp.severity.${a.defaultSeverity}`)}</Tag>}
      <span className="block text-hud-muted">{a.description[lang]}</span>
    </li>
  ));

  const jobs = (manifest.jobs ?? []).map((j) => (
    <li key={j.id}>
      <code>{j.id}</code>
      {j.defaultInterval && <span className="text-hud-muted"> · {t('moduleHelp.interval', { value: j.defaultInterval })}</span>}
      {j.configurable && <span className="text-hud-muted"> · {t('moduleHelp.configurable')}</span>}
    </li>
  ));

  // Seuls les événements traduits par le module sont destinés à l'utilisateur.
  const events = (manifest.events ?? []).flatMap((e) => {
    const label = tm(moduleId, `events.${e.slice(moduleId.length + 1)}`, '');
    return label ? [<li key={e}>{label}</li>] : [];
  });

  const tools = (manifest.mcp?.tools ?? []).filter((x) => !x.internal).map((x) => (
    <li key={x.name}>
      <code className="break-all">{x.name}</code>{' '}
      {x.readOnly ? <Tag tone="text-hud-ok">{t('moduleHelp.read')}</Tag>
        : x.destructive ? <Tag tone="text-hud-danger">{t('moduleHelp.destructive')}</Tag>
          : <Tag tone="text-hud-warn">{t('moduleHelp.write')}</Tag>}{' '}
      {x.adminOnly && <Tag>{t('moduleHelp.admin')}</Tag>}
      {/* Les descriptions du manifeste ne sont rédigées qu'en français. */}
      {lang === 'fr' && <span className="block text-hud-muted">{x.description}</span>}
    </li>
  ));

  const sections = [
    ['config', fields], ['vault', slots], ['alerts', alerts], ['jobs', jobs], ['events', events], ['tools', tools],
  ] as const;
  if (sections.every(([, items]) => items.length === 0)) return null;
  return (
    <section className="mt-4">
      <h3 className="text-base font-semibold text-hud-primary">{t('moduleHelp.reference')}</h3>
      {sections.map(([key, items]) => <Section key={key} title={t(`moduleHelp.${key}`)}>{items}</Section>)}
    </section>
  );
}
