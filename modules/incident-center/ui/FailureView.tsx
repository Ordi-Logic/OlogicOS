import { useTranslation } from 'react-i18next';
import type { Failure } from './api';

export function FailureView({ f }: { f: Failure }) {
  const { t } = useTranslation('mod:incident-center');
  return (
    <div role="alert" className="rounded border border-hud-danger p-2 text-sm text-hud-danger">
      {t(`errors.${f.code}`, { defaultValue: t('errors.generic') })}
      {f.details.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs">{f.details.map((d) => <li key={d}>{d.replace(': ', ' — ')}</li>)}</ul>}
    </div>
  );
}
