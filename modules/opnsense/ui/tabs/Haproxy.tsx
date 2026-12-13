import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass } from '@ologicos/sdk';
import { base, errText, post, put, useAction, useLive } from '../useOpnsense';

interface Frontend { uuid: string; enabled: boolean; name: string | null; bind: string[]; mode: string | null; certificates: string[]; acls: string[] }
interface Backend { uuid: string; enabled: boolean; name: string | null; algorithm: string | null; healthCheck: string | null; servers: string[] }
interface Server { uuid: string; enabled: boolean; name: string | null; address: string | null; port: number | null; weight: number | null; mode: 'active' | 'backup' | 'disabled'; health: string | null }
const MODES = ['active', 'backup', 'disabled'] as const;

export default function Haproxy({ instanceId, canAct, onChanged }: { instanceId: string; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:opnsense');
  const fe = useLive<{ frontends: Frontend[] }>(instanceId, '/haproxy/frontends');
  const be = useLive<{ backends: Backend[] }>(instanceId, '/haproxy/backends');
  const sv = useLive<{ servers: Server[] }>(instanceId, '/haproxy/servers');
  const act = useAction();
  const [edit, setEdit] = useState<{ uuid: string; address: string; port: string; mode: Server['mode'] } | null>(null);
  const b = `${base(instanceId)}/haproxy`;
  const reload = () => { fe.reload(); be.reload(); sv.reload(); onChanged(); };
  const toggle = (seg: string, uuid: string, enabled: boolean) => void act.run(async () => { await post(`${b}/${seg}/${uuid}/toggle`, { enabled: !enabled }); reload(); }, 'haproxy.pendingApply');
  const sw = (seg: string, uuid: string, enabled: boolean, name: string | null) => (
    <input type="checkbox" checked={enabled} disabled={!canAct || act.busy} aria-label={t('haproxy.toggle', { name: name ?? uuid.slice(0, 8) })} onChange={() => toggle(seg, uuid, enabled)} />);
  const portNum = Number(edit?.port);
  const editValid = !!edit && edit.address.trim() !== '' && Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
  const listErr = fe.error ?? be.error ?? sv.error;

  return (
    <div className="flex flex-col gap-4">
      {act.error && <p role="alert" className="text-sm text-hud-danger" data-testid="opnsense-haproxy-error">{act.error === 'CONFIGTEST_FAILED' ? t('haproxy.configtestFailed') : t('actionError', { code: errText(t, act.error) })}</p>}
      {act.done && <p role="status" className="text-sm text-hud-ok">{t(act.done)}</p>}
      {listErr && <p role="alert" className="text-sm text-hud-danger">{errText(t, listErr)}</p>}
      {canAct && (
        <div className="flex items-center gap-3 rounded border border-hud-border p-2">
          <Button variant="primary" disabled={act.busy} onClick={() => void act.run(async () => { await post(`${b}/apply`); reload(); }, 'haproxy.applied')}>{t('haproxy.testAndApply')}</Button>
          <span className="text-xs text-hud-muted">{t('haproxy.applyHint')}</span>
        </div>)}

      <HudPanel title={t('haproxy.frontends')}>
        {!fe.data || fe.data.frontends.length === 0 ? <p className="text-sm text-hud-muted">{fe.loading ? t('loading') : t('none')}</p> : (
          <div className="overflow-auto"><table className="w-full text-left text-sm"><thead><tr className="hud-label"><th className="py-1 font-normal">{t('haproxy.enabled')}</th><th className="font-normal">{t('haproxy.name')}</th><th className="font-normal">{t('haproxy.bind')}</th><th className="font-normal">{t('haproxy.mode')}</th><th className="font-normal">{t('haproxy.certificates')}</th><th className="font-normal">{t('haproxy.acls')}</th></tr></thead>
            <tbody>{fe.data.frontends.map((f) => <tr key={f.uuid} className="border-t border-hud-border/50"><td className="py-1">{sw('frontends', f.uuid, f.enabled, f.name)}</td><td>{f.name ?? '—'}</td><td>{f.bind.join(', ') || '—'}</td><td>{f.mode ?? '—'}</td><td className="text-xs text-hud-muted">{f.certificates.join(', ') || '—'}</td><td className="text-xs text-hud-muted">{f.acls.join(', ') || '—'}</td></tr>)}</tbody></table></div>)}
      </HudPanel>

      <HudPanel title={t('haproxy.backends')}>
        {!be.data || be.data.backends.length === 0 ? <p className="text-sm text-hud-muted">{be.loading ? t('loading') : t('none')}</p> : (
          <div className="overflow-auto"><table className="w-full text-left text-sm"><thead><tr className="hud-label"><th className="py-1 font-normal">{t('haproxy.enabled')}</th><th className="font-normal">{t('haproxy.name')}</th><th className="font-normal">{t('haproxy.algorithm')}</th><th className="font-normal">{t('haproxy.healthCheck')}</th><th className="font-normal">{t('haproxy.members')}</th></tr></thead>
            <tbody>{be.data.backends.map((x) => <tr key={x.uuid} className="border-t border-hud-border/50"><td className="py-1">{sw('backends', x.uuid, x.enabled, x.name)}</td><td>{x.name ?? '—'}</td><td>{x.algorithm ?? '—'}</td><td>{x.healthCheck ?? '—'}</td><td className="text-xs text-hud-muted">{x.servers.join(', ') || '—'}</td></tr>)}</tbody></table></div>)}
      </HudPanel>

      <HudPanel title={t('haproxy.servers')}>
        {!sv.data || sv.data.servers.length === 0 ? <p className="text-sm text-hud-muted">{sv.loading ? t('loading') : t('none')}</p> : (
          <div className="overflow-auto"><table className="w-full text-left text-sm"><thead><tr className="hud-label"><th className="py-1 font-normal">{t('haproxy.enabled')}</th><th className="font-normal">{t('haproxy.name')}</th><th className="font-normal">{t('haproxy.address')}</th><th className="font-normal">{t('haproxy.port')}</th><th className="font-normal">{t('haproxy.weight')}</th><th className="font-normal">{t('haproxy.mode')}</th><th className="font-normal">{t('haproxy.health')}</th><th /></tr></thead>
            <tbody>{sv.data.servers.map((x) => <tr key={x.uuid} className="border-t border-hud-border/50"><td className="py-1">{sw('servers', x.uuid, x.enabled, x.name)}</td><td>{x.name ?? '—'}</td><td>{x.address ?? '—'}</td><td>{x.port ?? '—'}</td><td>{x.weight ?? '—'}</td><td className={x.mode === 'active' ? 'text-hud-ok' : 'text-hud-warn'}>{t(`haproxy.modes.${x.mode}`)}</td><td className="text-hud-muted">{x.health ?? '—'}</td>
              <td className="text-right">{canAct && <Button className="!px-2 !py-0.5 text-xs" disabled={act.busy} onClick={() => setEdit({ uuid: x.uuid, address: x.address ?? '', port: String(x.port ?? ''), mode: x.mode })}>{t('edit')}</Button>}</td></tr>)}</tbody></table></div>)}
        {edit && (
          <form className="mt-3 flex flex-wrap items-end gap-3 border-t border-hud-border pt-3" data-testid="opnsense-haproxy-edit"
            onSubmit={(e) => { e.preventDefault(); if (!editValid) return; void act.run(async () => { await put(`${b}/servers/${edit.uuid}`, { address: edit.address.trim(), port: portNum, mode: edit.mode }); setEdit(null); reload(); }, 'haproxy.pendingApply'); }}>
            <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('haproxy.address')}</span><input className={inputClass} value={edit.address} onChange={(e) => setEdit({ ...edit, address: e.target.value })} /></label>
            <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('haproxy.port')}</span><input className={inputClass} type="number" min={1} max={65535} value={edit.port} onChange={(e) => setEdit({ ...edit, port: e.target.value })} /></label>
            <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('haproxy.mode')}</span>
              <select className={inputClass} value={edit.mode} onChange={(e) => setEdit({ ...edit, mode: e.target.value as Server['mode'] })}>{MODES.map((m) => <option key={m} value={m}>{t(`haproxy.modes.${m}`)}</option>)}</select></label>
            <Button type="button" onClick={() => setEdit(null)}>{t('cancel')}</Button>
            <Button type="submit" variant="primary" disabled={!editValid || act.busy}>{t('save')}</Button>
          </form>)}
      </HudPanel>
    </div>
  );
}
