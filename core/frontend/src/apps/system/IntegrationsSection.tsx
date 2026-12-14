import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, Modal } from '../../components/ui';
import { Notice, Section } from './shared';
import IntegrationForm from './IntegrationForm';
import { useDrivers, useIntegrationActions, useIntegrations, type Integration, type IntegrationCategory } from './integrationsApi';

const CATEGORIES: IntegrationCategory[] = ['notification', 'email', 'storage'];
type Mode = { kind: 'create'; category: IntegrationCategory } | { kind: 'edit'; item: Integration } | { kind: 'delete'; item: Integration } | null;

function Card({ item, busy, onTest, onDuplicate, onEdit, onDelete, onToggle, onDefault }: {
  item: Integration; busy: boolean; onTest: () => void; onDuplicate: () => void; onEdit: () => void; onDelete: () => void; onToggle: (v: boolean) => void; onDefault: () => void;
}) {
  const { t } = useTranslation();
  const lt = item.lastTest;
  return (
    <li className={`rounded-md border border-hud-border/70 bg-hud-surface/40 p-3 ${item.enabled ? '' : 'opacity-70'}`} data-testid={`integration-${item.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.name}</span>
        <span className="rounded border border-hud-border px-1.5 py-0.5 text-[11px] text-hud-muted">{t(`system.integrations.drivers.${item.driver}`, { defaultValue: item.driver })}</span>
        {item.isDefault && <span className="rounded bg-hud-accent/20 px-1.5 py-0.5 text-[11px] text-hud-primary">{t('system.integrations.default')}</span>}
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" role="switch" aria-label={`${t('system.integrations.active')} — ${item.name}`} checked={item.enabled} disabled={busy} onChange={(e) => onToggle(e.target.checked)} className="accent-[var(--hud-accent)]" />
          {item.enabled ? t('system.integrations.active') : t('system.integrations.inactive')}
        </label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button disabled={busy} onClick={onTest}>{t('system.integrations.test')}</Button>
        <Button disabled={busy} onClick={onDuplicate}>{t('system.integrations.duplicate')}</Button>
        <Button disabled={busy} onClick={onEdit}>{t('common.edit')}</Button>
        {!item.isDefault && item.enabled && <Button disabled={busy} onClick={onDefault}>{t('system.integrations.makeDefault')}</Button>}
        <IconButton icon="trash" label={`${t('common.delete')} ${item.name}`} onClick={onDelete} className="hover:!text-hud-danger" />
        {lt && (
          <span className={`ml-auto text-xs ${lt.ok ? 'text-hud-ok' : 'text-hud-danger'}`}>
            {lt.ok ? t('system.integrations.testOk', { ms: lt.latencyMs }) : t('system.integrations.testFail', { code: t(`system.integrations.errorCodes.${lt.code}`, { defaultValue: lt.code ?? '' }) })}
          </span>
        )}
      </div>
    </li>
  );
}

export default function IntegrationsSection() {
  const { t } = useTranslation();
  const { data: items = [], isLoading } = useIntegrations();
  const { data: drivers = [] } = useDrivers();
  const a = useIntegrationActions();
  const [mode, setMode] = useState<Mode>(null);
  const [result, setResult] = useState<{ id: string; ok: boolean; ms: number; code?: string } | null>(null);
  const busy = a.test.isPending || a.update.isPending || a.duplicate.isPending || a.makeDefault.isPending;
  const close = () => { setMode(null); a.create.reset(); a.update.reset(); };

  if (isLoading) return <p className="text-sm text-hud-muted">{t('common.loading')}</p>;
  return (
    <div>
      <p className="mb-4 text-xs text-hud-muted">{t('system.integrations.intro')}</p>
      {CATEGORIES.map((cat) => {
        const list = items.filter((i) => i.category === cat);
        return (
          <Section key={cat} title={t(`system.integrations.categories.${cat}`)} hint={t(`system.integrations.categoryHints.${cat}`)}>
            {list.length === 0 ? <p className="text-sm text-hud-muted">{t('system.integrations.empty')}</p> : (
              <ul className="flex flex-col gap-2">
                {list.map((i) => (
                  <Card key={i.id} item={i} busy={busy}
                    onTest={() => a.test.mutate(i.id, { onSuccess: (r) => setResult({ id: i.id, ok: r.ok, ms: r.latencyMs, code: r.code }) })}
                    onDuplicate={() => a.duplicate.mutate(i.id, { onSuccess: (c) => setMode({ kind: 'edit', item: c }) })}
                    onEdit={() => setMode({ kind: 'edit', item: i })} onDelete={() => setMode({ kind: 'delete', item: i })}
                    onToggle={(enabled) => a.update.mutate({ id: i.id, patch: { enabled } })} onDefault={() => a.makeDefault.mutate(i.id)} />
                ))}
              </ul>
            )}
            <div><Button onClick={() => setMode({ kind: 'create', category: cat })}>{t('system.integrations.add')}</Button></div>
          </Section>
        );
      })}
      {result && <Notice kind={result.ok ? 'ok' : 'error'}>{result.ok ? t('system.integrations.testOk', { ms: result.ms }) : t('system.integrations.testFail', { code: t(`system.integrations.errorCodes.${result.code}`, { defaultValue: result.code ?? '' }) })}</Notice>}
      {(a.update.isError && mode === null) && <Notice kind="error">{t('system.errors.generic')}</Notice>}

      {mode?.kind === 'create' && (
        <IntegrationForm drivers={drivers} category={mode.category} pending={a.create.isPending} error={a.create.error} onClose={close}
          onSubmit={(body) => a.create.mutate(body, { onSuccess: close })} />
      )}
      {mode?.kind === 'edit' && (
        <IntegrationForm drivers={drivers} category={mode.item.category} initial={mode.item} pending={a.update.isPending} error={a.update.error} onClose={close}
          onSubmit={(patch) => a.update.mutate({ id: mode.item.id, patch }, { onSuccess: close })} />
      )}
      {mode?.kind === 'delete' && (
        <Modal title={t('system.integrations.deleteTitle')} onClose={close}>
          <p className="text-sm">{t('system.integrations.deleteConfirm', { name: mode.item.name })}</p>
          <div className="mt-4 flex justify-end gap-2"><Button onClick={close}>{t('common.cancel')}</Button><Button variant="danger" disabled={a.remove.isPending} onClick={() => a.remove.mutate(mode.item.id, { onSuccess: close })}>{t('common.delete')}</Button></div>
        </Modal>
      )}
    </div>
  );
}
