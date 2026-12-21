import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../auth/session';
import { useModules } from '../../sdk/data';
import { tm } from '../../i18n';
import { Button, IconButton, Modal, inputClass } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { Field, Notice, errText } from '../system/shared';

interface Group { id: string; name: string; description: string; allowedModules: '*' | string[]; memberIds: string[] }
interface Member { id: string; email: string; displayName: string; serviceOnly?: boolean }
const QK = ['system-groups-full'];

function GroupForm({ initial, onClose }: { initial?: Group; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: modules = [] } = useModules();
  const { data: users = [] } = useQuery({ queryKey: ['system-users'], queryFn: () => apiFetch<Member[]>('/api/system/users') });
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [all, setAll] = useState(initial?.allowedModules === '*');
  const [picked, setPicked] = useState<string[]>(Array.isArray(initial?.allowedModules) ? initial.allowedModules : []);
  const [members, setMembers] = useState<string[]>(initial?.memberIds ?? []);
  const save = useMutation({
    mutationFn: async () => {
      const body = { name: name.trim(), description: description.trim(), allowedModules: all ? '*' : picked };
      const g = initial ? await apiFetch<Group>(`/api/system/groups/${initial.id}`, { method: 'PATCH', json: body }) : await apiFetch<Group>('/api/system/groups', { method: 'POST', json: body });
      const before = new Set(initial?.memberIds ?? []);
      const add = members.filter((m) => !before.has(m)); const remove = [...before].filter((m) => !members.includes(m));
      if (add.length || remove.length) await apiFetch(`/api/system/groups/${g.id}/members`, { method: 'PUT', json: { add, remove } });
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: QK }); void qc.invalidateQueries({ queryKey: ['system-groups'] }); void qc.invalidateQueries({ queryKey: ['system-users'] }); onClose(); },
  });
  const toggle = (list: string[], set: (v: string[]) => void, id: string, on: boolean) => set(on ? [...list, id] : list.filter((x) => x !== id));
  return (
    <Modal title={initial ? t('usersApp.groupEdit', { name: initial.name }) : t('usersApp.groupNew')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
        <Field label={t('usersApp.groupName')}><input className={inputClass} value={name} maxLength={60} autoComplete="off" onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('usersApp.groupDescription')}><input className={inputClass} value={description} maxLength={300} autoComplete="off" onChange={(e) => setDescription(e.target.value)} /></Field>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="hud-label mb-1">{t('usersApp.groupModules')}</legend>
          <p className="text-xs text-hud-muted">{t('usersApp.groupModulesHint')}</p>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="accent-[var(--hud-accent)]" />{t('system.users.allModules')}</label>
          {!all && modules.filter((m) => m.status === 'loaded').map((m) => (
            <label key={m.id} className="ml-5 flex items-center gap-2 text-sm"><input type="checkbox" checked={picked.includes(m.id)} onChange={(e) => toggle(picked, setPicked, m.id, e.target.checked)} className="accent-[var(--hud-accent)]" />{tm(m.id, m.manifest?.name, m.id)}</label>
          ))}
        </fieldset>
        <fieldset className="flex max-h-48 flex-col gap-1.5 overflow-y-auto" data-testid="group-members">
          <legend className="hud-label mb-1">{t('usersApp.groupMembers')}</legend>
          {users.map((u) => (
            <label key={u.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={members.includes(u.id)} onChange={(e) => toggle(members, setMembers, u.id, e.target.checked)} className="accent-[var(--hud-accent)]" />{u.displayName} <span className="text-xs text-hud-muted">{u.email}{u.serviceOnly ? ` · ${t('usersApp.serviceBadge')}` : ''}</span></label>
          ))}
        </fieldset>
        {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={!name.trim() || save.isPending}>{t('common.save')}</Button></div>
      </form>
    </Modal>
  );
}

export default function GroupsTab() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data = [], isLoading, isError } = useQuery({ queryKey: QK, queryFn: () => apiFetch<Group[]>('/api/system/groups') });
  const [mode, setMode] = useState<{ kind: 'create' } | { kind: 'edit'; group: Group } | { kind: 'delete'; group: Group; force?: boolean } | null>(null);
  const del = useMutation({
    mutationFn: ({ id, force }: { id: string; force?: boolean }) => apiFetch(`/api/system/groups/${id}${force ? '?force=true' : ''}`, { method: 'DELETE' }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: QK }); void qc.invalidateQueries({ queryKey: ['system-groups'] }); void qc.invalidateQueries({ queryKey: ['system-users'] }); setMode(null); },
  });
  const modulesOf = (g: Group) => (g.allowedModules === '*' ? t('system.users.allModules') : g.allowedModules.length ? g.allowedModules.join(', ') : '—');
  return (
    <div>
      <div className="mb-3 flex items-start justify-between gap-3">
        <p className="text-xs text-hud-muted">{t('usersApp.groupsIntro')}</p>
        <Button variant="primary" className="shrink-0 whitespace-nowrap" onClick={() => setMode({ kind: 'create' })}><Icon name="plus" size={15} />{t('usersApp.groupNew')}</Button>
      </div>
      {isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p>
        : isError ? <Notice kind="error">{t('system.errors.generic')}</Notice>
        : data.length === 0 ? <p className="text-sm text-hud-muted">{t('usersApp.groupsEmpty')}</p>
        : (
          <table className="w-full text-sm">
            <thead><tr className="hud-label text-left">{['name', 'members', 'modules'].map((c) => <th key={c} className="px-2 py-1.5 font-normal first:pl-0">{t(`usersApp.col.${c}`)}</th>)}<th /></tr></thead>
            <tbody>
              {data.map((g) => (
                <tr key={g.id} className="border-t border-hud-border/60">
                  <td className="py-2 pr-2"><div className="font-medium">{g.name}</div>{g.description && <div className="text-xs text-hud-muted">{g.description}</div>}</td>
                  <td className="px-2 text-xs">{g.memberIds.length}</td>
                  <td className="px-2 text-xs">{modulesOf(g)}</td>
                  <td className="pl-2"><div className="flex items-center justify-end gap-0.5">
                    <IconButton icon="edit" label={`${t('common.edit')} ${g.name}`} onClick={() => setMode({ kind: 'edit', group: g })} />
                    <IconButton icon="trash" label={`${t('common.delete')} ${g.name}`} onClick={() => { del.reset(); setMode({ kind: 'delete', group: g }); }} className="hover:!text-hud-danger" />
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      {mode?.kind === 'create' && <GroupForm onClose={() => setMode(null)} />}
      {mode?.kind === 'edit' && <GroupForm initial={mode.group} onClose={() => setMode(null)} />}
      {mode?.kind === 'delete' && (
        <Modal title={t('usersApp.groupDeleteTitle')} onClose={() => setMode(null)}>
          <p className="text-sm">{t('usersApp.groupDeleteConfirm', { name: mode.group.name })}</p>
          {del.isError && <div className="mt-2"><Notice kind="error">{errText(t, del.error)}</Notice></div>}
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={() => setMode(null)}>{t('common.cancel')}</Button>
            {del.isError
              ? <Button variant="danger" disabled={del.isPending} onClick={() => del.mutate({ id: mode.group.id, force: true })}>{t('usersApp.groupDeleteForce')}</Button>
              : <Button variant="danger" disabled={del.isPending} onClick={() => del.mutate({ id: mode.group.id })}>{t('common.delete')}</Button>}
          </div>
        </Modal>
      )}
    </div>
  );
}
