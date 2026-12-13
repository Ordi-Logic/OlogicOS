import { useTranslation } from 'react-i18next';
import { Button, HudPanel } from '@ologicos/sdk';
import { base, errText, post, useAction, useLive } from '../useOpnsense';

interface HttpServer { uuid: string; enabled: boolean; serverNames: string[]; listenHttp: string[]; listenHttps: string[]; certificate: string | null; forceHttps: boolean }
interface Location { uuid: string; enabled: boolean; path: string | null; upstream: string | null; websocket: boolean; accessRules: string[] }
interface Upstream { uuid: string; enabled: boolean; name: string | null; servers: string[] }
interface UpServer { uuid: string; enabled: boolean; address: string | null; port: number | null; priority: number | null }

export default function Nginx({ instanceId, canAct, onChanged }: { instanceId: string; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:opnsense');
  const srv = useLive<{ servers: HttpServer[] }>(instanceId, '/nginx/servers');
  const loc = useLive<{ locations: Location[] }>(instanceId, '/nginx/locations');
  const up = useLive<{ upstreams: Upstream[]; servers: UpServer[] }>(instanceId, '/nginx/upstreams');
  const act = useAction();
  const b = `${base(instanceId)}/nginx`;
  const reload = () => { srv.reload(); loc.reload(); up.reload(); onChanged(); };
  const sw = (seg: string, uuid: string, enabled: boolean, name: string) => (
    <input type="checkbox" checked={enabled} disabled={!canAct || act.busy} aria-label={t('nginx.toggle', { name })} onChange={() => void act.run(async () => { await post(`${b}/${seg}/${uuid}/toggle`, { enabled: !enabled }); reload(); }, 'nginx.pendingApply')} />);
  const head = (...keys: string[]) => <thead><tr className="hud-label">{keys.map((k) => <th key={k} className="py-1 font-normal">{t(`nginx.${k}`)}</th>)}</tr></thead>;
  const empty = (loading: boolean) => <p className="text-sm text-hud-muted">{loading ? t('loading') : t('none')}</p>;
  const listErr = srv.error ?? loc.error ?? up.error;

  return (
    <div className="flex flex-col gap-4">
      {act.error && <p role="alert" className="text-sm text-hud-danger">{act.error === 'CONFIGTEST_FAILED' ? t('nginx.configtestFailed') : t('actionError', { code: errText(t, act.error) })}</p>}
      {act.done && <p role="status" className="text-sm text-hud-ok">{t(act.done)}</p>}
      {listErr && <p role="alert" className="text-sm text-hud-danger">{errText(t, listErr)}</p>}
      {canAct && <div className="flex items-center gap-3 rounded border border-hud-border p-2"><Button variant="primary" disabled={act.busy} onClick={() => void act.run(async () => { await post(`${b}/apply`); reload(); }, 'nginx.applied')}>{t('nginx.reconfigure')}</Button></div>}

      <HudPanel title={t('nginx.servers')}>
        {!srv.data || srv.data.servers.length === 0 ? empty(srv.loading) : (
          <div className="overflow-auto"><table className="w-full text-left text-sm">{head('enabled', 'serverName', 'http', 'https', 'certificate', 'forceHttps')}
            <tbody>{srv.data.servers.map((s) => <tr key={s.uuid} className="border-t border-hud-border/50"><td className="py-1">{sw('servers', s.uuid, s.enabled, s.serverNames[0] ?? s.uuid.slice(0, 8))}</td><td>{s.serverNames.join(', ') || '—'}</td><td>{s.listenHttp.join(', ') || '—'}</td><td>{s.listenHttps.join(', ') || '—'}</td><td className="text-xs text-hud-muted">{s.certificate ?? '—'}</td><td>{s.forceHttps ? t('yes') : t('no')}</td></tr>)}</tbody></table></div>)}
      </HudPanel>

      <HudPanel title={t('nginx.locations')}>
        {!loc.data || loc.data.locations.length === 0 ? empty(loc.loading) : (
          <div className="overflow-auto"><table className="w-full text-left text-sm">{head('enabled', 'path', 'upstream', 'websocket', 'access')}
            <tbody>{loc.data.locations.map((l) => <tr key={l.uuid} className="border-t border-hud-border/50"><td className="py-1">{sw('locations', l.uuid, l.enabled, l.path ?? l.uuid.slice(0, 8))}</td><td>{l.path ?? '—'}</td><td>{l.upstream ?? '—'}</td><td>{l.websocket ? t('yes') : t('no')}</td><td className="text-xs text-hud-muted">{l.accessRules.join(', ') || '—'}</td></tr>)}</tbody></table></div>)}
      </HudPanel>

      <HudPanel title={t('nginx.upstreams')}>
        {!up.data || up.data.upstreams.length === 0 ? empty(up.loading) : (
          <div className="overflow-auto"><table className="w-full text-left text-sm">{head('enabled', 'name', 'members')}
            <tbody>{up.data.upstreams.map((u) => <tr key={u.uuid} className="border-t border-hud-border/50"><td className="py-1">{sw('upstreams', u.uuid, u.enabled, u.name ?? u.uuid.slice(0, 8))}</td><td>{u.name ?? '—'}</td><td className="text-xs text-hud-muted">{u.servers.join(', ') || '—'}</td></tr>)}</tbody></table></div>)}
        {up.data && up.data.servers.length > 0 && (
          <div className="mt-3 overflow-auto border-t border-hud-border pt-3"><table className="w-full text-left text-sm">{head('enabled', 'address', 'port', 'priority')}
            <tbody>{up.data.servers.map((s) => <tr key={s.uuid} className="border-t border-hud-border/50"><td className="py-1">{sw('upstream-servers', s.uuid, s.enabled, s.address ?? s.uuid.slice(0, 8))}</td><td>{s.address ?? '—'}</td><td>{s.port ?? '—'}</td><td>{s.priority ?? '—'}</td></tr>)}</tbody></table></div>)}
      </HudPanel>
    </div>
  );
}
