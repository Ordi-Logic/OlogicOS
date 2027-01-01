import { useIsPocket } from '../../shell/pocket/context';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../auth/session';
import { Button, IconButton, Modal, inputClass } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { CredentialModal } from './CredentialModal';
import { RevealDialog } from './RevealDialog';
import { AuditTab } from './AuditTab';
import { TotpDialog } from './TotpDialog';
import { TYPE_ICONS, expiryStateOf, vaultApi, type Credential } from './api';

type Filter = { kind: 'all' } | { kind: 'folder'; folder: string } | { kind: 'certApi' } | { kind: 'expiring' };
type Dialog = { kind: 'edit'; credential: Credential | null } | { kind: 'reveal' | 'totp' | 'usage' | 'delete'; credential: Credential } | null;

const DEFAULT_FOLDERS = ['infrastructure', 'network', 'databases'] as const;

export function matchesFilter(c: Credential, f: Filter): boolean {
  switch (f.kind) {
    case 'folder': return c.folder.toLowerCase() === f.folder.toLowerCase();
    case 'certApi': return c.type === 'certificate' || c.type === 'api_token';
    case 'expiring': return expiryStateOf(c) !== null;
    default: return true;
  }
}

function UsageDialog({ credential, onClose }: { credential: Credential; onClose: () => void }) {
  const { t } = useTranslation();
  const { data = [], isLoading } = useQuery({ queryKey: ['vault', 'usage', credential.id], queryFn: () => vaultApi.usage(credential.id) });
  return (
    <Modal title={t('vault.usage.title', { label: credential.label })} onClose={onClose}>
      {isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p> : (
        <ul className="flex flex-col gap-1 text-sm">
          {data.map((u) => (
            <li key={u.instanceId} className="flex justify-between gap-2 border-b border-hud-border/60 py-1">
              <span>{u.name}{!u.enabled && <span className="ml-2 text-xs text-hud-muted">({t('vault.usage.disabled')})</span>}</span>
              <span className="text-xs text-hud-muted">{u.moduleId}</span>
            </li>
          ))}
          {credential.usageCount > data.length && <li className="text-xs text-hud-muted">{t('vault.usage.hidden', { count: credential.usageCount - data.length })}</li>}
        </ul>
      )}
    </Modal>
  );
}

export default function VaultWindow() {
  const pocket = useIsPocket();
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const role = useAuth((s) => s.user?.role);
  const isAdmin = role === 'admin';
  const isViewer = role === 'viewer';
  const allowed = isAdmin || isViewer || role === 'operator';
  const [tab, setTab] = useState<'credentials' | 'audit'>('credentials');
  const [filter, setFilter] = useState<Filter>({ kind: 'all' });
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const { data: items = [], isLoading, isError } = useQuery({ queryKey: ['vault', 'credentials'], queryFn: vaultApi.list, enabled: allowed });
  const refresh = () => qc.invalidateQueries({ queryKey: ['vault'] });
  const remove = useMutation({
    mutationFn: (c: Credential) => vaultApi.remove(c.id),
    onSuccess: () => { void refresh(); setDialog(null); },
  });
  const close = () => { setDialog(null); remove.reset(); };

  if (!allowed) return <p className="p-6 text-sm text-hud-muted">{t('vault.forbidden')}</p>;

  const folders = [...new Map([...DEFAULT_FOLDERS.map((k) => t(`vault.folders.${k}`)), ...items.map((c) => c.folder).filter(Boolean)].map((f) => [f.toLowerCase(), f])).values()];
  const q = query.trim().toLowerCase();
  const shown = items.filter((c) => matchesFilter(c, filter) && (!q || [c.label, c.usernamePreview ?? '', c.description, ...c.tags].join(' ').toLowerCase().includes(q)));
  const navItem = (key: string, label: string, f: Filter) => {
    const active = f.kind === filter.kind && (f.kind !== 'folder' || (filter.kind === 'folder' && filter.folder === f.folder));
    return (
      <li key={key}>
        <button type="button" aria-current={active} onClick={() => { setFilter(f); setTab('credentials'); }}
          className={`flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition ${active && tab === 'credentials' ? 'border-hud-accent bg-hud-accent/15' : 'border-transparent hover:bg-hud-accent/10'}`}>
          <span className="min-w-0 break-words">{label}</span>
          <span className="text-xs text-hud-muted">{items.filter((c) => matchesFilter(c, f)).length}</span>
        </button>
      </li>
    );
  };

  return (
    <div className={`flex h-full min-h-0 ${pocket ? 'flex-col' : ''}`} data-testid="vault-window">
      <nav aria-label={t('vault.nav')} className={`shrink-0 overflow-auto border-hud-border p-2 ${pocket ? 'max-h-48 w-full border-b' : 'w-56 border-r'}`}>
        <ul className="flex flex-col gap-1">{navItem('all', t('vault.filters.all'), { kind: 'all' })}</ul>
        <p className="hud-label mt-3 px-2 py-1">{t('vault.filters.folders')}</p>
        <ul className="flex flex-col gap-1">{folders.map((f) => navItem(`f:${f}`, f, { kind: 'folder', folder: f }))}</ul>
        <p className="hud-label mt-3 px-2 py-1">{t('vault.filters.views')}</p>
        <ul className="flex flex-col gap-1">
          {navItem('certApi', t('vault.filters.certApi'), { kind: 'certApi' })}
          {navItem('expiring', t('vault.filters.expiring'), { kind: 'expiring' })}
        </ul>
        {isAdmin && (
          <button type="button" role="tab" aria-selected={tab === 'audit'} onClick={() => setTab('audit')}
            className={`mt-3 flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition ${tab === 'audit' ? 'border-hud-accent bg-hud-accent/15' : 'border-transparent hover:bg-hud-accent/10'}`}>
            <Icon name="list" size={15} />{t('vault.audit.tab')}
          </button>
        )}
      </nav>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        {tab === 'audit' && isAdmin ? <AuditTab /> : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
            <div className="flex items-center gap-2">
              <input className={inputClass} value={query} placeholder={t('vault.search')} aria-label={t('vault.search')} onChange={(e) => setQuery(e.target.value)} />
              <Button variant="primary" className="shrink-0" onClick={() => setDialog({ kind: 'edit', credential: null })}><Icon name="plus" size={15} />{t('vault.add')}</Button>
            </div>
            {isError && <p role="alert" className="text-xs text-hud-danger">{t('common.error')}</p>}
            {isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p> : shown.length === 0 ? <p className="text-sm text-hud-muted">{t('vault.empty')}</p> : (
              <ul className="grid min-h-0 auto-rows-min grid-cols-1 gap-2 overflow-auto xl:grid-cols-2">
                {shown.map((c) => {
                  const expiry = expiryStateOf(c);
                  return (
                    <li key={c.id} data-testid="vault-card" className="hud-glass flex flex-col gap-2 rounded-lg border border-hud-border p-3">
                      <div className="flex items-start gap-2">
                        <Icon name={TYPE_ICONS[c.type]} size={18} className="mt-0.5 shrink-0 text-hud-primary" />
                        <div className="min-w-0 flex-1">
                          <p className="break-words text-sm font-medium">{c.label}</p>
                          <p className="text-xs text-hud-muted">{t(`vault.types.${c.type}`)}{c.usernamePreview ? ` · ${c.usernamePreview}` : ''}</p>
                        </div>
                        {c.canEdit && <IconButton icon="trash" label={`${t('common.delete')} ${c.label}`} onClick={() => setDialog({ kind: 'delete', credential: c })} className="hover:!text-hud-danger" />}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        {c.usageCount > 0 && !isViewer ? (
                          <button type="button" onClick={() => setDialog({ kind: 'usage', credential: c })} className="rounded-full border border-hud-accent px-2 py-0.5 text-hud-primary hover:bg-hud-accent/15">{t('vault.usedBy', { count: c.usageCount })}</button>
                        ) : !isViewer && <span className="rounded-full border border-hud-border px-2 py-0.5 text-hud-muted">{t('vault.unused')}</span>}
                        {expiry && <span className={`rounded-full border px-2 py-0.5 ${expiry === 'expired' ? 'border-hud-danger text-hud-danger' : 'border-hud-warn text-hud-warn'}`}>{t(`vault.expiry.${expiry}`, { date: new Date(c.expiresAt!).toLocaleDateString(i18n.language) })}</span>}
                        {!c.canReveal && <span className="rounded-full border border-hud-border px-2 py-0.5 text-hud-muted">{t('vault.blindBadge')}</span>}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button disabled={!c.canReveal} title={c.canReveal ? undefined : t('vault.blindBadge')} onClick={() => setDialog({ kind: 'reveal', credential: c })}>{t('vault.revealCopy')}</Button>
                        {c.hasTotp && c.canUse && <Button onClick={() => setDialog({ kind: 'totp', credential: c })}>{t('vault.totp.code')}</Button>}
                        {c.canEdit && <Button onClick={() => setDialog({ kind: 'edit', credential: c })}>{t('vault.rotateEdit')}</Button>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </section>

      {dialog?.kind === 'edit' && <CredentialModal credential={dialog.credential} isAdmin={isAdmin} personal={isViewer} onClose={close} onSaved={() => { void refresh(); close(); }} />}
      {dialog?.kind === 'reveal' && <RevealDialog credential={dialog.credential} onClose={close} />}
      {dialog?.kind === 'totp' && <TotpDialog credential={dialog.credential} onClose={close} />}
      {dialog?.kind === 'usage' && <UsageDialog credential={dialog.credential} onClose={close} />}
      {dialog?.kind === 'delete' && (
        <Modal title={t('vault.delete.title')} onClose={close}>
          <p className="text-sm">{t('vault.delete.confirm', { label: dialog.credential.label })}</p>
          {dialog.credential.usageCount > 0 && <p className="mt-2 text-xs text-hud-warn">{t('vault.delete.inUse', { count: dialog.credential.usageCount })}</p>}
          {remove.error && <p role="alert" className="mt-2 text-xs text-hud-danger">{(remove.error as Error).message}</p>}
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={close}>{t('common.cancel')}</Button>
            <Button variant="danger" disabled={remove.isPending || dialog.credential.usageCount > 0} onClick={() => remove.mutate(dialog.credential)}>{t('common.delete')}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
