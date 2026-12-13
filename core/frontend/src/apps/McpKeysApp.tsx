import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, useAuth } from '../auth/session';
import { useModules } from '../sdk/data';
import { tm } from '../i18n';
import { Button, IconButton, Modal, inputClass } from '../components/ui';
import { Icon } from '../components/Icon';
import type { ApiError } from '../auth/session';

interface McpKey { id: string; name: string; prefix: string; modules: string[]; readOnly: boolean; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
const QK = ['mcp-keys'];

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (k: string) => void }) {
  const { t } = useTranslation();
  const { data: modules = [] } = useModules();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [all, setAll] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  const [readOnly, setReadOnly] = useState(true);
  const create = useMutation({
    mutationFn: () => apiFetch<McpKey & { key: string }>('/api/mcp-keys', { method: 'POST', json: { name: name.trim(), readOnly, ...(all ? {} : { modules: picked }) } }),
    onSuccess: (k) => { void qc.invalidateQueries({ queryKey: QK }); onCreated(k.key); },
  });
  const valid = name.trim().length > 0 && (all || picked.length > 0);
  return (
    <Modal title={t('mcpkeys.createTitle')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) create.mutate(); }}>
        <label className="flex flex-col gap-1"><span className="hud-label">{t('mcpkeys.nameLabel')}</span>
          <input className={inputClass} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoComplete="off" /></label>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="hud-label mb-1">{t('mcpkeys.modulesLabel')}</legend>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="accent-[var(--hud-accent)]" />{t('mcpkeys.allLabel')}</label>
          {!all && modules.filter((m) => m.status === 'loaded').map((m) => (
            <label key={m.id} className="ml-5 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={picked.includes(m.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, m.id] : p.filter((x) => x !== m.id)))} className="accent-[var(--hud-accent)]" />
              {tm(m.id, m.manifest?.name, m.id)}
            </label>
          ))}
        </fieldset>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} className="accent-[var(--hud-accent)]" />{t('mcpkeys.readOnlyLabel')}</label>
        {!readOnly && <p role="alert" className="rounded-md border border-hud-warn/60 bg-hud-warn/10 p-2 text-xs text-hud-warn">{t('mcpkeys.writeWarning')}</p>}
        {create.error && <p role="alert" className="text-xs text-hud-danger">{(create.error as ApiError).message}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={!valid || create.isPending}>{t('mcpkeys.create')}</Button></div>
      </form>
    </Modal>
  );
}

/** La clé n'existe qu'ici, en mémoire, le temps de la copier : fermer la fenêtre la fait disparaître. */
function KeyShown({ secret, onDone }: { secret: string; onDone: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <Modal title={t('mcpkeys.createdTitle')} onClose={onDone}>
      <p role="alert" className="mb-3 text-sm text-hud-warn">{t('mcpkeys.createdWarn')}</p>
      <input readOnly aria-label={t('mcpkeys.createdTitle')} className={`${inputClass} font-mono text-xs`} value={secret} onFocus={(e) => e.currentTarget.select()} />
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={() => { void navigator.clipboard?.writeText(secret).then(() => setCopied(true)); }}><Icon name="copy" size={15} />{copied ? t('mcpkeys.copied') : t('mcpkeys.copy')}</Button>
        <Button variant="primary" onClick={onDone}>{t('mcpkeys.done')}</Button>
      </div>
    </Modal>
  );
}

export default function McpKeysApp() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const { data = [], isLoading, isError } = useQuery({ queryKey: QK, queryFn: () => apiFetch<McpKey[]>('/api/mcp-keys'), enabled: isAdmin });
  const [dialog, setDialog] = useState<'create' | { revoke: McpKey } | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/mcp-keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: QK }); setDialog(null); },
  });
  if (!isAdmin) return <p className="p-6 text-sm text-hud-muted">{t('mcpkeys.adminOnly')}</p>;
  const when = (v: string | null) => (v ? new Date(v).toLocaleString(i18n.language) : t('common.never'));

  return (
    <div className="flex h-full min-h-0 flex-col p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <p className="text-xs text-hud-muted">{t('mcpkeys.intro', { url: `${location.origin}/mcp` })}</p>
        <Button variant="primary" className="shrink-0 whitespace-nowrap" onClick={() => setDialog('create')}><Icon name="plus" size={15} />{t('mcpkeys.new')}</Button>
      </div>
      {isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p>
        : isError ? <p role="alert" className="text-sm text-hud-danger">{t('mcpkeys.loadError')}</p>
        : data.length === 0 ? <p className="text-sm text-hud-muted">{t('mcpkeys.empty')}</p>
        : (
          <div className="min-h-0 overflow-auto">
            <table className="w-full text-sm">
              <thead><tr className="hud-label text-left">{['name', 'prefix', 'scope', 'mode', 'lastUsed', 'status'].map((c) => <th key={c} className="px-2 py-1.5 font-normal first:pl-0">{t(`mcpkeys.${c}`)}</th>)}<th /></tr></thead>
              <tbody>
                {data.map((k) => (
                  <tr key={k.id} className={`border-t border-hud-border/60 ${k.revokedAt ? 'opacity-50' : ''}`}>
                    <td className="py-2 pr-2 font-medium">{k.name}</td>
                    <td className="px-2 font-mono text-xs">jmcp_{k.prefix}…</td>
                    <td className="px-2 text-xs">{k.modules.includes('*') ? t('mcpkeys.allModules') : k.modules.join(', ')}</td>
                    <td className="px-2 text-xs"><span className={k.readOnly ? 'text-hud-ok' : 'text-hud-warn'}>{k.readOnly ? t('mcpkeys.readOnly') : t('mcpkeys.readWrite')}</span></td>
                    <td className="px-2 text-xs text-hud-muted">{when(k.lastUsedAt)}</td>
                    <td className="px-2 text-xs">{k.revokedAt ? t('mcpkeys.revoked') : t('mcpkeys.active')}</td>
                    <td className="pl-2 text-right">{!k.revokedAt && <IconButton icon="trash" label={`${t('mcpkeys.revoke')} ${k.name}`} onClick={() => setDialog({ revoke: k })} className="hover:!text-hud-danger" />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {dialog === 'create' && <CreateDialog onClose={() => setDialog(null)} onCreated={(k) => { setDialog(null); setSecret(k); }} />}
      {secret && <KeyShown secret={secret} onDone={() => setSecret(null)} />}
      {dialog && typeof dialog === 'object' && (
        <Modal title={t('mcpkeys.revokeTitle')} onClose={() => setDialog(null)}>
          <p className="text-sm">{t('mcpkeys.revokeConfirm', { name: dialog.revoke.name })}</p>
          {revoke.error && <p role="alert" className="mt-2 text-xs text-hud-danger">{(revoke.error as ApiError).message}</p>}
          <div className="mt-4 flex justify-end gap-2"><Button onClick={() => setDialog(null)}>{t('common.cancel')}</Button><Button variant="danger" disabled={revoke.isPending} onClick={() => revoke.mutate(dialog.revoke.id)}>{t('mcpkeys.revoke')}</Button></div>
        </Modal>
      )}
    </div>
  );
}
