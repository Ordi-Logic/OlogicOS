import { useTranslation } from 'react-i18next';
import { HudPanel, Meter, StatusDot } from '@ologicos/sdk';
import { fmtBytes, fmtUptime, type View } from '../useProxmox';
import TaskList from '../components/TaskList';

export default function Overview({ view, multi }: { view: View; multi: boolean }) {
  const { t } = useTranslation('mod:proxmox-ve');
  return (
    <div className="flex flex-col gap-4">
      {view.alerts.length > 0 && (
        <HudPanel title={t('alerts.title')}>
          <ul className="flex flex-col gap-1 text-sm" data-testid="proxmox-alerts">
            {view.alerts.map((a, i) => (
              <li key={`${a.kind}-${a.id}-${i}`} className={a.severity === 'critical' ? 'text-hud-danger' : 'text-hud-warn'}>
                {multi && <span className="mr-2 text-hud-muted">{a.instanceName}</span>}{t(`alerts.${a.kind}`, { id: a.id, pct: a.pct ?? '', defaultValue: a.kind })}
              </li>))}
          </ul>
        </HudPanel>)}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="proxmox-nodes">
        {view.nodes.map((n) => (
          <HudPanel key={`${n.instanceId}/${n.name}`} title={<>{multi ? `${n.instanceName} · ` : ''}{n.name}</>} actions={<StatusDot status={n.status === 'online' ? 'ok' : n.status === 'offline' ? 'down' : 'unknown'} />}>
            <div className="flex flex-col gap-2 p-3">
              <Meter value={n.cpuPct} label={t('stats.cpu')} />
              <Meter value={n.memPct} label={t('stats.mem')} display={`${fmtBytes(n.memB, t)} / ${fmtBytes(n.maxMemB, t)}`} />
              {n.rootfs && <Meter value={n.rootfs.pct} label={t('stats.rootfs')} />}
              <p className="text-xs text-hud-muted">{t('stats.uptime')} {fmtUptime(n.uptimeSec, t)} · {t('stats.load')} {n.loadavg.length ? n.loadavg.join(' / ') : '—'}{n.pveVersion ? ` · PVE ${n.pveVersion}` : ''}</p>
              {n.services.length > 0 && (
                <p className="flex flex-wrap gap-2 text-xs">{n.services.map((s) => <span key={s.name} className={s.running ? 'text-hud-ok' : 'text-hud-danger'}>{s.name}</span>)}</p>)}
            </div>
          </HudPanel>))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <HudPanel title={t('storage.title')}>
          <div className="flex flex-col gap-2 p-3">
            {view.storages.length === 0 && <p className="text-sm text-hud-muted">{t('none')}</p>}
            {view.storages.map((s) => <Meter key={`${s.instanceId}/${s.id}`} value={s.status === 'available' ? s.pct : null} warn={85} label={`${multi ? `${s.instanceName} · ` : ''}${s.id}`} display={s.status === 'available' ? `${fmtBytes(s.usedB, t)} / ${fmtBytes(s.totalB, t)}` : t('storage.unavailable')} />)}
          </div>
        </HudPanel>
        <HudPanel title={t('tasks.title')}><TaskList tasks={view.tasks.slice(0, 8)} multi={multi} /></HudPanel>
      </div>
    </div>
  );
}
