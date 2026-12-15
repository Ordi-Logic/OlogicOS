import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from '@ologicos/sdk';

/** Liste dynamique « + Ajouter » : `render` affiche les champs d'une ligne. */
export default function ListEditor<T>({ label, rows, onChange, blank, render, testId }: { label: string; rows: T[]; onChange: (r: T[]) => void; blank: T; render: (row: T, set: (patch: Partial<T>) => void, i: number) => ReactNode; testId: string }) {
  const { t } = useTranslation('mod:docker-manager');
  return (
    <fieldset className="flex flex-col gap-1" data-testid={testId}>
      <legend className="mb-1 flex w-full items-center justify-between text-xs uppercase tracking-wide text-hud-muted">{label}
        <Button className="px-2 py-0.5 text-xs" type="button" data-testid={`${testId}-add`} onClick={() => onChange([...rows, { ...blank }])}>{t('deploy.add')}</Button>
      </legend>
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-1">
          {render(r, (p) => onChange(rows.map((x, j) => (j === i ? { ...x, ...p } : x))), i)}
          <IconButton icon="x" label={t('deploy.remove')} onClick={() => onChange(rows.filter((_, j) => j !== i))} />
        </div>))}
    </fieldset>
  );
}
