import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass, Modal } from '../../components/ui';
import { ApiError } from '../../auth/session';
import { Field, Notice } from './shared';
import { useConvertCommand, useDeployTargets, useMasterActions, type MasterItem, type MastersView, type Satellite } from './satellitesApi';

function useErr() {
  const { t } = useTranslation();
  return (e: unknown) => t(`masters.errors.${e instanceof ApiError ? (e.code ?? e.message) : 'generic'}`, { defaultValue: t('masters.errors.generic') });
}

const stateOf = (m: MasterItem, switchingTo: string | null) => (m.active ? 'active' : m.id === switchingTo ? 'switching' : !m.online ? 'offline' : m.ready ? 'ready' : 'notReady');
const DOT = { active: 'bg-hud-ok', ready: 'bg-hud-accent', switching: 'bg-hud-warn', notReady: 'bg-hud-warn', offline: 'bg-hud-danger' } as const;

/** Maîtres connus : lequel est actif, lesquels sont prêts, bascule volontaire et retour automatique. */
export function MastersPanel({ view }: { view: MastersView }) {
  const { t } = useTranslation();
  const err = useErr();
  const a = useMasterActions();
  const [target, setTarget] = useState<MasterItem | null>(null);
  const [delay, setDelay] = useState<number | null>(null);
  const seconds = delay ?? view.failbackDelaySeconds;
  const close = () => { setTarget(null); a.promote.reset(); };
  return (
    <section data-testid="masters-panel" className="mb-4 rounded-md border border-hud-border/70 bg-hud-surface/40 p-3">
      <h3 className="hud-label">{t('masters.title')}</h3>
      <p className="mb-2 mt-1 text-xs text-hud-muted">{t('masters.intro')}</p>
      <ul className="flex flex-col gap-2">
        {view.items.map((m) => {
          const st = stateOf(m, view.switchingTo);
          const notes = [...m.reasons.map((r) => t(`masters.errors.${r}`, { defaultValue: t('masters.errors.NOT_READY') })), ...m.warnings.map((w) => t(`masters.warnings.${w}`, { defaultValue: w }))];
          return (
            <li key={m.id} data-testid={`master-${m.id}`} className="text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span aria-hidden className={`h-2 w-2 rounded-full ${DOT[st]}`} />
                <span className="min-w-0 flex-1 truncate font-medium">{m.name}<span className="ml-2 text-xs font-normal text-hud-muted">{t(`masters.kind.${m.kind}`)}{m.kind === 'secondary' && ` · ${t('masters.priority', { n: m.priority })}`}</span></span>
                <span className="text-xs">{t(`masters.state.${st}`)}</span>
                {st === 'ready' && <Button disabled={!!view.switchingTo} onClick={() => setTarget(m)}>{t(m.kind === 'primary' ? 'masters.handBack' : 'masters.promote')}</Button>}
              </div>
              {m.online && notes.length > 0 && <p className="ml-4 text-xs text-hud-warn">{notes.join(' ')}</p>}
              {m.missingModules.length > 0 && <p className="ml-4 text-xs text-hud-warn">{t('masters.missing', { list: m.missingModules.join(', ') })}</p>}
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
        <label className="flex items-center gap-2"><input type="checkbox" checked={view.failback} disabled={a.settings.isPending} onChange={(e) => a.settings.mutate({ failback: e.target.checked })} />{t('masters.failback')}</label>
        {view.failback && (
          <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); a.settings.mutate({ failbackDelaySeconds: seconds }, { onSuccess: () => setDelay(null) }); }}>
            <label className="flex items-center gap-2">{t('masters.failbackDelay')}<input type="number" min={30} max={86400} required className={`${inputClass} !w-24`} value={seconds} onChange={(e) => setDelay(Number(e.target.value))} /></label>
            {delay !== null && delay !== view.failbackDelaySeconds && <Button type="submit" disabled={a.settings.isPending}>{t('masters.save')}</Button>}
          </form>
        )}
      </div>
      {a.settings.isError && <Notice kind="error">{err(a.settings.error)}</Notice>}
      {target && (
        <Modal title={t('masters.promoteTitle')} onClose={close}>
          <p className="text-sm">{t('masters.promoteConfirm', { name: target.name })}</p>
          {a.promote.isError && <Notice kind="error">{err(a.promote.error)}</Notice>}
          <div className="mt-4 flex justify-end gap-2"><Button onClick={close}>{t('common.cancel')}</Button><Button variant="primary" disabled={a.promote.isPending} onClick={() => a.promote.mutate(target.id, { onSuccess: close })}>{t(target.kind === 'primary' ? 'masters.handBack' : 'masters.promote')}</Button></div>
        </Modal>
      )}
    </section>
  );
}

/** Conversion sur place d'un satellite ordinaire : par SSH depuis la console, ou commande à lancer soi-même. */
export function ConvertModal({ item, onClose }: { item: Satellite; onClose: () => void }) {
  const { t } = useTranslation();
  const err = useErr();
  const a = useMasterActions();
  const targets = useDeployTargets(true);
  const [sel, setSel] = useState<string | null>(null); const [port, setPort] = useState('3000'); const [manual, setManual] = useState(false); const [ok, setOk] = useState(false);
  const items = (targets.data?.items ?? []).filter((x) => x.kind === 'ssh');
  const address = item.hostInfo?.address;
  const target = sel ?? items.find((x) => address && x.host === address)?.instanceId ?? '';
  const n = Number(port); const validPort = Number.isInteger(n) && n >= 1 && n <= 65535;
  const command = useConvertCommand(item.id, n, manual && validPort);
  return (
    <Modal title={t('masters.convert')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); a.convert.mutate({ id: item.id, port: n, target: { kind: 'ssh', instanceId: target } }, { onSuccess: onClose }); }}>
        <p className="text-xs text-hud-muted">{t('masters.convertHint', { name: item.name })}</p>
        <Field label={t('masters.convertHost')} hint={t('masters.convertHostHint')}>
          <select className={inputClass} value={target} onChange={(e) => setSel(e.target.value)}>
            <option value="" />
            {items.map((x) => <option key={x.instanceId} value={x.instanceId}>{x.name}{x.host ? ` — ${x.host}` : ''}</option>)}
          </select>
        </Field>
        {targets.isSuccess && items.length === 0 && <p className="text-xs text-hud-warn">{t('masters.convertNoHost')}</p>}
        <Field label={t('masters.convertPort')}><input type="number" min={1} max={65535} required className={inputClass} value={port} onChange={(e) => setPort(e.target.value)} /></Field>
        <label className="flex items-start gap-2 text-xs text-hud-warn"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="mt-0.5" /><span>{t('masters.convertConfirm')}</span></label>
        {a.convert.isError && <Notice kind="error">{err(a.convert.error)}</Notice>}
        <details className="text-xs" onToggle={(e) => setManual(e.currentTarget.open)}>
          <summary className="cursor-pointer text-hud-muted">{t('masters.convertManual')}</summary>
          <p className="my-1 text-hud-muted">{t('masters.convertManualHint')}</p>
          {command.isError && <Notice kind="error">{err(command.error)}</Notice>}
          {command.data && <pre data-testid="convert-command" className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-hud-border bg-hud-bg/40 p-2">{command.data.command}</pre>}
        </details>
        <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={!ok || !target || !validPort || a.convert.isPending}>{t('masters.convertStart')}</Button></div>
      </form>
    </Modal>
  );
}

export function DesignateModal({ item, onClose }: { item: Satellite; onClose: () => void }) {
  const { t } = useTranslation();
  const err = useErr();
  const a = useMasterActions();
  const role = item.masterRole;
  const [url, setUrl] = useState(role?.channelUrl ?? ''); const [priority, setPriority] = useState(role ? String(role.priority) : ''); const [mongo, setMongo] = useState(''); const [reset, setReset] = useState(false); const [ok, setOk] = useState(false);
  const submit = () => a.designate.mutate({ id: item.id, ...(url.trim() ? { channelUrl: url.trim() } : {}), ...(priority ? { priority: Number(priority) } : {}), ...(reset ? { mongoUri: null } : mongo.trim() ? { mongoUri: mongo.trim() } : {}) }, { onSuccess: onClose });
  return (
    <Modal title={t(role ? 'masters.editRole' : 'masters.designate')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <p className="text-xs text-hud-muted">{t('masters.designateHint')}</p>
        <Field label={t('masters.channelUrl')} hint={t('masters.channelUrlHint')}><input type="url" maxLength={300} className={inputClass} placeholder={`https://${item.hostInfo?.address ?? item.hostInfo?.hostname ?? 'host'}:3001`} value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
        <Field label={t('masters.priorityLabel')}><input type="number" min={1} max={99} className={inputClass} value={priority} onChange={(e) => setPriority(e.target.value)} /></Field>
        <Field label={t('masters.mongoUri')} hint={t(role?.ownMongoUri ? 'masters.mongoUriKept' : 'masters.mongoUriHint')}><input type="password" name="master-mongo-uri" autoComplete="new-password" data-1p-ignore data-lpignore="true" maxLength={2000} disabled={reset} className={inputClass} value={mongo} onChange={(e) => setMongo(e.target.value)} /></Field>
        {role?.ownMongoUri && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={reset} onChange={(e) => setReset(e.target.checked)} />{t('masters.mongoUriReset')}</label>}
        <label className="flex items-start gap-2 text-xs text-hud-warn"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="mt-0.5" /><span>{t('masters.designateConfirm')}</span></label>
        {a.designate.isError && <Notice kind="error">{err(a.designate.error)}</Notice>}
        <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={!ok || a.designate.isPending}>{t(role ? 'masters.save' : 'masters.designate')}</Button></div>
      </form>
    </Modal>
  );
}

export function RemoveRoleModal({ item, onClose }: { item: Satellite; onClose: () => void }) {
  const { t } = useTranslation();
  const err = useErr();
  const a = useMasterActions();
  const done = a.undesignate.data;
  return (
    <Modal title={t('masters.undesignate')} onClose={onClose}>
      {!done && <p className="text-sm">{t('masters.undesignateConfirm', { name: item.name })}</p>}
      {done && !done.erased && <Notice kind="error">{t('masters.notErased')}</Notice>}
      <p className="mt-2 text-xs text-hud-warn">{t('masters.keysReminder')}</p>
      {a.undesignate.isError && <Notice kind="error">{err(a.undesignate.error)}</Notice>}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose}>{t(done ? 'common.close' : 'common.cancel')}</Button>
        {!done && <Button variant="danger" disabled={a.undesignate.isPending} onClick={() => a.undesignate.mutate(item.id)}>{t('masters.undesignate')}</Button>}
      </div>
    </Modal>
  );
}
