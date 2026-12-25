import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, inputClass, Modal } from '../../components/ui';
import { ApiError } from '../../auth/session';
import { Field, Notice } from './shared';
import { ConvertModal, DesignateModal, MastersPanel, RemoveRoleModal } from './MastersPanel';
import { useDeployTargets, useMasters, useSatelliteActions, useSatellites, type DeployBody, type Deployment, type Satellite, type SatelliteStatus } from './satellitesApi';

const DOT: Record<SatelliteStatus, string> = { online: 'bg-hud-ok', offline: 'bg-hud-danger', pending: 'bg-hud-warn', revoked: 'bg-hud-muted' };
type Mode = { kind: 'create' | 'host' } | { kind: 'revoke' | 'delete' | 'dockerHost' | 'designate' | 'undesignate' | 'convert'; item: Satellite } | null;

/** Message traduit d'une erreur serveur (codes génériques uniquement). */
function useErr() {
  const { t } = useTranslation();
  return (e: unknown) => {
    const code = e instanceof ApiError ? (e.code ?? e.message) : 'generic';
    return t(`system.satellites.errors.${code}`, { defaultValue: t('system.satellites.errors.generic') });
  };
}

function Command({ label, text }: { label: string; text: string }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(text); setDone(true); } catch { /* presse-papiers indisponible */ } };
  return (
    <div className="mb-3">
      <div className="mb-1 flex items-center gap-2"><span className="hud-label">{label}</span><Button onClick={() => void copy()}>{done ? t('system.satellites.copied') : t('system.satellites.copy')}</Button></div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-hud-border bg-hud-bg/40 p-2 text-xs">{text}</pre>
    </div>
  );
}

function DeployModal({ deployment, onClose }: { deployment: Deployment; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Modal wide title={t('system.satellites.deployTitle')} onClose={onClose}>
      <p className="mb-3 text-xs text-hud-muted">{t('system.satellites.deployHint')}</p>
      <Command label={t('system.satellites.script')} text={deployment.deploy.script} />
      <Command label={t('system.satellites.docker')} text={deployment.deploy.docker} />
      <Command label={t('system.satellites.compose')} text={deployment.deploy.compose} />
      <div className="mt-2 flex justify-end"><Button onClick={onClose}>{t('common.close')}</Button></div>
    </Modal>
  );
}

function CreateModal({ pending, error, onSubmit, onClose }: { pending: boolean; error: unknown; onSubmit: (b: { name: string; siteLabel?: string; masterUrl?: string; secondary?: boolean }) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const err = useErr();
  const [name, setName] = useState(''); const [site, setSite] = useState(''); const [url, setUrl] = useState(''); const [secondary, setSecondary] = useState(false);
  return (
    <Modal title={t('system.satellites.add')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); onSubmit({ name: name.trim(), siteLabel: site.trim() || undefined, masterUrl: url.trim() || undefined, ...(secondary ? { secondary } : {}) }); }}>
        <Field label={t('system.satellites.name')}><input required maxLength={60} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('system.satellites.siteLabel')}><input maxLength={80} className={inputClass} value={site} onChange={(e) => setSite(e.target.value)} /></Field>
        <Field label={t('system.satellites.masterUrl')} hint={t('system.satellites.masterUrlHint')}><input className={inputClass} placeholder={t('system.satellites.masterUrlPlaceholder')} value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
        <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={secondary} onChange={(e) => setSecondary(e.target.checked)} className="mt-0.5" /><span>{t('masters.createSecondary')}</span></label>
        {!!error && <Notice kind="error">{err(error)}</Notice>}
        <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={pending || !name.trim()}>{t('system.satellites.create')}</Button></div>
      </form>
    </Modal>
  );
}

function HostModal({ pending, error, onSubmit, onClose }: { pending: boolean; error: unknown; onSubmit: (b: DeployBody) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const err = useErr();
  const targets = useDeployTargets(true);
  const [name, setName] = useState(''); const [site, setSite] = useState(''); const [url, setUrl] = useState(''); const [sel, setSel] = useState(''); const [mode, setMode] = useState<'systemd' | 'pm2' | 'docker'>('systemd'); const [secondary, setSecondary] = useState(false); const [ok, setOk] = useState(false);
  const items = targets.data?.items ?? [];
  const target = items.find((x) => `${x.kind}:${x.instanceId}` === sel);
  return (
    <Modal title={t('system.satellites.deployHostTitle')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (target) onSubmit({ name: name.trim(), siteLabel: site.trim() || undefined, masterUrl: url.trim() || undefined, mode: target.kind === 'ssh' ? mode : undefined, ...(target.kind === 'ssh' && secondary ? { secondary } : {}), confirm: true, target: { kind: target.kind, instanceId: target.instanceId } }); }}>
        <p className="text-xs text-hud-muted">{t('system.satellites.deployHostHint')}</p>
        <Field label={t('system.satellites.name')}><input required maxLength={60} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('system.satellites.siteLabel')}><input maxLength={80} className={inputClass} value={site} onChange={(e) => setSite(e.target.value)} /></Field>
        <Field label={t('system.satellites.masterUrl')} hint={t('system.satellites.masterUrlHint')}><input className={inputClass} placeholder={t('system.satellites.masterUrlPlaceholder')} value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
        <Field label={t('system.satellites.target')}>
          {targets.isSuccess && items.length === 0 ? <p className="text-xs text-hud-warn">{t('system.satellites.targetNone')}</p> : (
            <select required className={inputClass} value={sel} onChange={(e) => setSel(e.target.value)}>
              <option value="" />
              {items.map((x) => <option key={`${x.kind}:${x.instanceId}`} value={`${x.kind}:${x.instanceId}`}>{x.name}{x.host ? ` — ${x.host}` : ''} ({t(x.kind === 'ssh' ? 'system.satellites.targetSsh' : 'system.satellites.targetDocker')})</option>)}
            </select>
          )}
        </Field>
        {target?.kind === 'ssh' && (
          <Field label={t('system.satellites.installMode')}>
            <select className={inputClass} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="systemd">{t('system.satellites.modeSystemd')}</option><option value="pm2">{t('system.satellites.modePm2')}</option><option value="docker">{t('system.satellites.modeDocker')}</option>
            </select>
          </Field>
        )}
        {target?.kind === 'ssh' && (
          <div className="text-xs">
            <label className="flex items-start gap-2"><input type="checkbox" checked={secondary} onChange={(e) => setSecondary(e.target.checked)} className="mt-0.5" /><span>{t('masters.createSecondary')}</span></label>
            {secondary && <p className="ml-5 mt-1 text-hud-muted">{t('masters.deploySecondaryHint')}</p>}
          </div>
        )}
        <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="mt-0.5" /><span>{t('system.satellites.deployConfirm')}</span></label>
        {!!error && <Notice kind="error">{err(error)}</Notice>}
        <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={pending || !name.trim() || !target || !ok}>{t('system.satellites.deployStart')}</Button></div>
      </form>
    </Modal>
  );
}

function DockerHostModal({ item, pending, error, onSubmit, onClose }: { item: Satellite; pending: boolean; error: unknown; onSubmit: (dockerHostId: string | null) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const err = useErr();
  const targets = useDeployTargets(true);
  const [sel, setSel] = useState(item.dockerHostId ?? '');
  const items = (targets.data?.items ?? []).filter((x) => x.kind === 'docker');
  return (
    <Modal title={t('system.satellites.dockerHostTitle')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); onSubmit(sel || null); }}>
        <p className="text-xs text-hud-muted">{t('system.satellites.dockerHostHint')}</p>
        <Field label={t('system.satellites.dockerHostSelect')}>
          <select className={inputClass} value={sel} onChange={(e) => setSel(e.target.value)}>
            <option value="">{t('system.satellites.dockerHostUnlink')}</option>
            {items.map((x) => <option key={x.instanceId} value={x.instanceId}>{x.name}{x.host ? ` — ${x.host}` : ''}</option>)}
          </select>
        </Field>
        {targets.isSuccess && items.length === 0 && <p className="text-xs text-hud-warn">{t('system.satellites.targetNone')}</p>}
        {!!error && <Notice kind="error">{err(error)}</Notice>}
        <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={pending}>{t('system.satellites.save')}</Button></div>
      </form>
    </Modal>
  );
}

export default function SatellitesSection() {
  const { t, i18n } = useTranslation();
  const err = useErr();
  const { data, isLoading } = useSatellites();
  const masters = useMasters(!!data?.items.some((s) => s.masterRole));
  const a = useSatelliteActions();
  const [mode, setMode] = useState<Mode>(null);
  const [deployment, setDeployment] = useState<Deployment | null>(null);
  const close = () => { setMode(null); a.create.reset(); a.deploy.reset(); a.linkDockerHost.reset(); a.remove.reset(); };
  const { data: hosts } = useDeployTargets(!!data?.available);
  const hostName = (id?: string | null) => (id ? (hosts?.items.find((x) => x.kind === 'docker' && x.instanceId === id)?.name ?? t('system.satellites.dockerHostUnknown')) : null);
  const fmt = (d: string | null) => (d ? new Date(d).toLocaleString(i18n.language) : t('system.satellites.never'));

  if (isLoading || !data) return <p className="text-sm text-hud-muted">{t('common.loading')}</p>;
  return (
    <div>
      <p className="mb-2 text-xs text-hud-muted">{t('system.satellites.intro')}</p>
      {data.channel && (
        <p className="mb-4 break-all text-xs text-hud-muted">{t('system.satellites.channel', { port: data.channel.port })}{data.channel.fingerprint && <> {t('system.satellites.fingerprint')} <span className="font-mono text-hud-primary">{data.channel.fingerprint}</span></>}</p>
      )}
      {!data.available && <Notice kind="error">{t('system.satellites.locked')}</Notice>}
      {masters.data && <MastersPanel view={masters.data} />}
      {data.items.length === 0 ? <p className="mb-3 text-sm text-hud-muted">{t('system.satellites.empty')}</p> : (
        <ul className="mb-3 flex flex-col gap-2">
          {data.items.map((s) => (
            <li key={s.id} data-testid={`satellite-${s.id}`} className="rounded-md border border-hud-border/70 bg-hud-surface/40 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span aria-hidden className={`h-2 w-2 rounded-full ${DOT[s.status]}`} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{s.name}{s.siteLabel && <span className="ml-2 text-xs font-normal text-hud-muted">{s.siteLabel}</span>}</span>
                {s.masterRole && <span className="rounded border border-hud-accent/60 px-1.5 text-xs text-hud-accent">{t('masters.badge', { n: s.masterRole.priority })}</span>}
                <span className="text-xs">{t(`system.satellites.status.${s.status}`)}</span>
              </div>
              <div className="mt-1 text-xs text-hud-muted">
                {s.version && <span className="mr-3">{t('system.satellites.version', { v: s.version })}</span>}
                {s.outdated && <span className="mr-3 text-hud-warn" title={t('system.satellites.outdatedHint')}>{t('system.satellites.outdated')}</span>}
                {s.update && (
                  <span className={`mr-3 ${s.update.status === 'completed' ? 'text-hud-ok' : s.update.status === 'running' ? 'text-hud-accent' : 'text-hud-danger'}`} data-testid={`satellite-update-${s.id}`}>
                    {t(`system.satellites.updateState.${s.update.status}`, { to: s.update.to ?? '', pct: s.update.percent, step: t(`system.satellites.updateSteps.${s.update.step}`, { defaultValue: s.update.step }), code: s.update.code ? t(`system.satellites.errors.${s.update.code}`, { defaultValue: s.update.code }) : '' })}
                  </span>
                )}
                {s.deploy && (
                  <span className={`mr-3 ${s.deploy.status === 'completed' ? 'text-hud-ok' : s.deploy.status === 'running' ? 'text-hud-accent' : 'text-hud-danger'}`} data-testid={`satellite-deploy-${s.id}`}>
                    {t(`${s.deploy.action === 'convert' ? 'masters.convertState' : 'system.satellites.deployState'}.${s.deploy.status}`, { step: t(`system.satellites.deploySteps.${s.deploy.step}`, { defaultValue: s.deploy.step }), pct: s.deploy.percent, code: s.deploy.code ? t([`${s.deploy.action === 'convert' ? 'masters' : 'system.satellites'}.errors.${s.deploy.code}`, `system.satellites.errors.${s.deploy.code}`], { defaultValue: s.deploy.code }) : '' })}
                  </span>
                )}
                {!!s.deploy?.log?.length && (
                  <details className="mt-1 w-full" open={s.deploy.status === 'failed'}>
                    <summary className="cursor-pointer text-hud-muted">{t('system.satellites.deployLog', { n: s.deploy.log.length })}</summary>
                    <pre data-testid={`satellite-deploy-log-${s.id}`} className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md border border-hud-border bg-hud-bg/40 p-2 text-xs">{s.deploy.log.join('\n')}</pre>
                  </details>
                )}
                {s.status !== 'revoked' && <span className="mr-3" data-testid={`satellite-dockerhost-${s.id}`}>{s.dockerHostId ? t('system.satellites.dockerHost', { name: hostName(s.dockerHostId) }) : t('system.satellites.dockerHostNone')}</span>}
                {s.hostInfo && <span className="mr-3">{s.hostInfo.hostname} · {s.hostInfo.platform}/{s.hostInfo.arch}</span>}
                <span>{t('system.satellites.lastSeen', { d: fmt(s.lastSeenAt) })}</span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {s.status !== 'revoked' && data.available && (
                  <Button disabled={a.newToken.isPending} onClick={() => a.newToken.mutate({ id: s.id }, { onSuccess: setDeployment })}>{t('system.satellites.newToken')}</Button>
                )}
                {s.status !== 'revoked' && data.available && (
                  <Button onClick={() => setMode({ kind: 'dockerHost', item: s })}>{t('system.satellites.dockerHostLink')}</Button>
                )}
                {s.outdated && s.status === 'online' && data.available && s.update?.status !== 'running' && (
                  <Button variant="primary" disabled={a.update.isPending} onClick={() => a.update.mutate(s.id)}>{t('system.satellites.update')}</Button>
                )}
                {s.masterCapable && s.status !== 'revoked' && data.available && <Button onClick={() => setMode({ kind: 'designate', item: s })}>{t(s.masterRole ? 'masters.editRole' : 'masters.designate')}</Button>}
                {!s.masterCapable && s.status === 'online' && data.available && s.hostInfo?.platform !== 'win32' && s.deploy?.status !== 'running' && (
                  <Button disabled={s.outdated} title={s.outdated ? t('masters.errors.VERSION_MISMATCH') : undefined} onClick={() => setMode({ kind: 'convert', item: s })}>{t('masters.convert')}</Button>
                )}
                {s.masterRole && <Button onClick={() => setMode({ kind: 'undesignate', item: s })}>{t('masters.undesignate')}</Button>}
                {s.status !== 'revoked' && <Button onClick={() => setMode({ kind: 'revoke', item: s })}>{t('system.satellites.revoke')}</Button>}
                <IconButton icon="trash" label={`${t('common.delete')} ${s.name}`} onClick={() => setMode({ kind: 'delete', item: s })} className="hover:!text-hud-danger" />
              </div>
            </li>
          ))}
        </ul>
      )}
      {a.update.isError && <Notice kind="error">{err(a.update.error)}</Notice>}
      {a.newToken.isError && <Notice kind="error">{err(a.newToken.error)}</Notice>}
      <Button variant="primary" disabled={!data.available} onClick={() => setMode({ kind: 'create' })}>{t('system.satellites.add')}</Button>
      <Button className="ml-2" disabled={!data.available} onClick={() => setMode({ kind: 'host' })}>{t('system.satellites.deployHost')}</Button>

      {mode?.kind === 'host' && <HostModal pending={a.deploy.isPending} error={a.deploy.error} onClose={close} onSubmit={(b) => a.deploy.mutate(b, { onSuccess: close })} />}
      {mode?.kind === 'create' && <CreateModal pending={a.create.isPending} error={a.create.error} onClose={close} onSubmit={(b) => a.create.mutate(b, { onSuccess: (d) => { close(); setDeployment(d); } })} />}
      {mode?.kind === 'designate' && <DesignateModal item={mode.item} onClose={close} />}
      {mode?.kind === 'convert' && <ConvertModal item={mode.item} onClose={close} />}
      {mode?.kind === 'undesignate' && <RemoveRoleModal item={mode.item} onClose={close} />}
      {mode?.kind === 'dockerHost' && <DockerHostModal item={mode.item} pending={a.linkDockerHost.isPending} error={a.linkDockerHost.error} onClose={close} onSubmit={(dockerHostId) => a.linkDockerHost.mutate({ id: mode.item.id, dockerHostId }, { onSuccess: close })} />}
      {(mode?.kind === 'revoke' || mode?.kind === 'delete') && (
        <Modal title={t(mode.kind === 'revoke' ? 'system.satellites.revokeTitle' : 'system.satellites.deleteTitle')} onClose={close}>
          <p className="text-sm">{t(mode.kind === 'revoke' ? 'system.satellites.revokeConfirm' : 'system.satellites.deleteConfirm', { name: mode.item.name })}</p>
          {mode.item.masterRole && <Notice kind="error">{t('masters.keysReminder')}</Notice>}
          {mode.kind === 'delete' && a.remove.isError && <Notice kind="error">{err(a.remove.error)}</Notice>}
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={close}>{t('common.cancel')}</Button>
            {mode.kind === 'delete' && a.remove.error instanceof ApiError && a.remove.error.code === 'SATELLITE_IN_USE' ? (
              <Button variant="danger" disabled={a.remove.isPending} onClick={() => a.remove.mutate({ id: mode.item.id, detach: true }, { onSuccess: close })}>{t('system.satellites.deleteDetach')}</Button>
            ) : (
              <Button variant="danger" onClick={() => (mode.kind === 'revoke' ? a.revoke.mutate(mode.item.id, { onSuccess: close }) : a.remove.mutate({ id: mode.item.id }, { onSuccess: close }))}>{t(mode.kind === 'revoke' ? 'system.satellites.revoke' : 'common.delete')}</Button>
            )}
          </div>
        </Modal>
      )}
      {deployment && <DeployModal deployment={deployment} onClose={() => setDeployment(null)} />}
    </div>
  );
}
