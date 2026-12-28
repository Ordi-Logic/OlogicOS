import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button, inputClass, Modal } from '../../components/ui';
import { ApiError, apiFetch } from '../../auth/session';
import { Field, Notice } from './shared';
import { useSsoActions, useSsoClients, useSsoInfo, type SsoClient, type SsoClientResult, type SsoClientType } from './ssoClientsApi';

const TYPES: SsoClientType[] = ['confidential', 'public', 'forward'];
const lines = (v: string) => v.split('\n').map((s) => s.trim()).filter(Boolean);

function useErr() {
  const { t } = useTranslation();
  return (e: unknown) => t(`system.sso.errors.${e instanceof ApiError ? e.message : 'generic'}`, { defaultValue: t('system.sso.errors.generic') });
}

const Value = ({ label, value }: { label: string; value: string }) => (
  <div><span className="hud-label">{label}</span><code className="block select-all break-all text-xs">{value}</code></div>
);

/** Ce qu'il faut recopier dans l'application ou le reverse proxy. */
function Connection({ client, issuer }: { client: SsoClient; issuer: string | null }) {
  const { t } = useTranslation();
  if (!issuer) return null;
  return (
    <div className="flex flex-col gap-2 rounded-md border border-hud-border bg-hud-bg/40 p-2">
      {client.type === 'forward' ? (<>
        <Value label={t('system.sso.verifyUrl')} value={`${issuer}/api/idp/forward/verify/${client.id}`} />
        <Value label={t('system.sso.proxyPath')} value={`${client.appUrl}/_ologicos/${client.id}/`} />
      </>) : (<>
        <Value label={t('system.sso.issuer')} value={issuer} />
        <Value label={t('system.sso.discovery')} value={`${issuer}/.well-known/openid-configuration`} />
        <Value label={t('system.sso.clientId')} value={client.id} />
      </>)}
    </div>
  );
}

function Picker({ legend, items, value, onChange }: { legend: string; items: { id: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  if (!items.length) return null;
  return (
    <fieldset className="flex max-h-40 flex-col gap-1 overflow-auto"><legend className="hud-label mb-1">{legend}</legend>
      {items.map((i) => (
        <label key={i.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-[var(--hud-accent)]" checked={value.includes(i.id)} onChange={(e) => onChange(e.target.checked ? [...value, i.id] : value.filter((x) => x !== i.id))} />
          {i.label}
        </label>
      ))}
    </fieldset>
  );
}

function ClientForm({ initial, onClose, onSaved }: { initial?: SsoClient; onClose: () => void; onSaved: (r: SsoClientResult) => void }) {
  const { t } = useTranslation();
  const err = useErr();
  const actions = useSsoActions();
  const { data: users = [] } = useQuery({ queryKey: ['system-users'], queryFn: () => apiFetch<{ id: string; email: string; displayName?: string }[]>('/api/system/users') });
  const { data: groups = [] } = useQuery({ queryKey: ['system-groups'], queryFn: () => apiFetch<{ id: string; name: string }[]>('/api/system/groups') });
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<SsoClientType>(initial?.type ?? 'confidential');
  const [redirects, setRedirects] = useState((initial?.redirectUris ?? []).join('\n'));
  const [logouts, setLogouts] = useState((initial?.postLogoutRedirectUris ?? []).join('\n'));
  const [appUrl, setAppUrl] = useState(initial?.appUrl ?? '');
  const [userIds, setUserIds] = useState(initial?.allowedUserIds ?? []);
  const [groupIds, setGroupIds] = useState(initial?.allowedGroupIds ?? []);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [emailVerified, setEmailVerified] = useState(initial?.emailVerified ?? false);
  const forward = type === 'forward';
  const valid = name.trim().length > 0 && (forward ? appUrl.trim().length > 0 : lines(redirects).length > 0);
  const save = () => {
    const body = {
      name: name.trim(), enabled, emailVerified, allowedUserIds: userIds, allowedGroupIds: groupIds,
      ...(forward ? { appUrl: appUrl.trim() } : { redirectUris: lines(redirects), postLogoutRedirectUris: lines(logouts) }),
    };
    (initial ? actions.update.mutateAsync({ id: initial.id, body }) : actions.create.mutateAsync({ ...body, type })).then(onSaved, () => undefined);
  };
  return (
    <Modal wide title={initial ? t('system.sso.editTitle', { name: initial.name }) : t('system.sso.createTitle')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) save(); }}>
        <Field label={t('system.sso.name')}><input className={inputClass} required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('system.sso.type')} hint={t(`system.sso.typeHint.${type}`)}>
          <select className={inputClass} value={type} disabled={!!initial} onChange={(e) => setType(e.target.value as SsoClientType)}>
            {TYPES.map((v) => <option key={v} value={v}>{t(`system.sso.types.${v}`)}</option>)}
          </select>
        </Field>
        {forward ? (
          <Field label={t('system.sso.appUrl')} hint={t('system.sso.appUrlHint')}><input className={`${inputClass} font-mono text-xs`} value={appUrl} placeholder="https://app.example.com" onChange={(e) => setAppUrl(e.target.value)} /></Field>
        ) : (<>
          <Field label={t('system.sso.redirectUris')} hint={t('system.sso.redirectUrisHint')}><textarea className={`${inputClass} font-mono text-xs`} rows={3} value={redirects} onChange={(e) => setRedirects(e.target.value)} /></Field>
          <Field label={t('system.sso.logoutUris')} hint={t('system.sso.logoutUrisHint')}><textarea className={`${inputClass} font-mono text-xs`} rows={2} value={logouts} onChange={(e) => setLogouts(e.target.value)} /></Field>
        </>)}
        <fieldset className="flex flex-col gap-3 rounded-md border border-hud-border p-3">
          <legend className="hud-label px-1">{t('system.sso.access')}</legend>
          <p className="text-xs text-hud-muted">{t('system.sso.accessHint')}</p>
          <Picker legend={t('system.sso.groups')} items={groups.map((g) => ({ id: g.id, label: g.name }))} value={groupIds} onChange={setGroupIds} />
          <Picker legend={t('system.sso.users')} items={users.map((u) => ({ id: u.id, label: u.displayName ? `${u.displayName} (${u.email})` : u.email }))} value={userIds} onChange={setUserIds} />
        </fieldset>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-[var(--hud-accent)]" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />{t('system.sso.enabled')}</label>
        {!forward && (
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 accent-[var(--hud-accent)]" checked={emailVerified} onChange={(e) => setEmailVerified(e.target.checked)} />
            <span>{t('system.sso.emailVerified')}<span className="block text-xs text-hud-muted">{t('system.sso.emailVerifiedHint')}</span></span></label>
        )}
        {(actions.create.isError || actions.update.isError) && <Notice kind="error">{err(actions.create.error ?? actions.update.error)}</Notice>}
        <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={!valid || actions.create.isPending || actions.update.isPending}>{t('common.save')}</Button></div>
      </form>
    </Modal>
  );
}

export default function SsoClientsSection() {
  const { t } = useTranslation();
  const err = useErr();
  const { data = [], isLoading, isError } = useSsoClients();
  const { data: info } = useSsoInfo();
  const actions = useSsoActions();
  const [form, setForm] = useState<{ item?: SsoClient } | null>(null);
  const [shown, setShown] = useState<SsoClientResult | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'delete' | 'secret'; client: SsoClient } | null>(null);
  const licensed = info?.licensed ?? true;
  const run = async () => {
    if (!confirm) return;
    if (confirm.kind === 'delete') await actions.remove.mutateAsync(confirm.client.id);
    else setShown(await actions.regenerate.mutateAsync(confirm.client.id));
    setConfirm(null);
  };
  return (
    <div>
      <p className="mb-3 text-xs text-hud-muted">{t('system.sso.hint')}</p>
      {!licensed && <p role="status" data-testid="sso-unlicensed" className="mb-3 rounded-md border border-hud-warn p-2 text-xs text-hud-warn">{t('system.sso.unlicensed')}</p>}
      {info && licensed && !info.issuer && <p role="status" data-testid="sso-no-url" className="mb-3 rounded-md border border-hud-warn p-2 text-xs text-hud-warn">{t('system.sso.noUrl')}</p>}
      <div className="mb-3"><Button variant="primary" disabled={!licensed} onClick={() => setForm({})}>{t('system.sso.add')}</Button></div>
      {isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p> : isError ? <Notice kind="error">{t('system.sso.errors.generic')}</Notice>
        : data.length === 0 ? <p className="text-sm text-hud-muted">{t('system.sso.empty')}</p>
        : (
          <ul className="flex flex-col gap-2">
            {data.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-hud-border p-3" data-testid={`sso-${c.id}`}>
                <div>
                  <div className="font-medium">{c.name} <span className="ml-1 rounded border border-hud-border px-1.5 py-0.5 text-xs text-hud-muted">{t(`system.sso.types.${c.type}`)}</span>
                    <span className={`ml-1 text-xs ${c.enabled ? 'text-hud-ok' : 'text-hud-muted'}`}>{c.enabled ? t('system.sso.on') : t('system.sso.off')}</span></div>
                  <div className="text-xs text-hud-muted">{c.appUrl ?? c.redirectUris[0]}</div>
                  {!c.allowedUserIds.length && !c.allowedGroupIds.length && <div className="text-xs text-hud-warn">{t('system.sso.nobody')}</div>}
                </div>
                <div className="flex gap-2">
                  <Button onClick={() => setShown({ client: c })}>{t('system.sso.connection')}</Button>
                  <Button onClick={() => setForm({ item: c })} disabled={!licensed}>{t('common.edit')}</Button>
                  {c.type === 'confidential' && <Button onClick={() => setConfirm({ kind: 'secret', client: c })} disabled={!licensed}>{t('system.sso.newSecret')}</Button>}
                  <Button onClick={() => setConfirm({ kind: 'delete', client: c })}>{t('common.delete')}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      {form && <ClientForm key={form.item?.id ?? 'new'} initial={form.item} onClose={() => setForm(null)} onSaved={(r) => { setForm(null); if (!form.item) setShown(r); }} />}
      {shown && (
        <Modal wide title={t('system.sso.connectionTitle', { name: shown.client.name })} onClose={() => setShown(null)}>
          <div className="flex flex-col gap-3">
            <Connection client={shown.client} issuer={info?.issuer ?? null} />
            {shown.secret && (<div className="rounded-md border border-hud-warn p-2"><Value label={t('system.sso.secret')} value={shown.secret} /><p className="text-xs text-hud-warn">{t('system.sso.secretOnce')}</p></div>)}
            <div className="flex justify-end"><Button onClick={() => setShown(null)}>{t('system.sso.done')}</Button></div>
          </div>
        </Modal>
      )}
      {confirm && (
        <Modal title={t(`system.sso.${confirm.kind}Title`)} onClose={() => setConfirm(null)}>
          <p className="mb-3 text-sm">{t(`system.sso.${confirm.kind}Confirm`, { name: confirm.client.name })}</p>
          {(actions.remove.isError || actions.regenerate.isError) && <Notice kind="error">{err(actions.remove.error ?? actions.regenerate.error)}</Notice>}
          <div className="flex justify-end gap-2"><Button onClick={() => setConfirm(null)}>{t('common.cancel')}</Button><Button variant="danger" onClick={() => void run().catch(() => undefined)}>{t(confirm.kind === 'delete' ? 'common.delete' : 'system.sso.newSecret')}</Button></div>
        </Modal>
      )}
    </div>
  );
}
