import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, HudPanel, Meter } from '@ologicos/sdk';
import { base, errText, fmtBytes, type View } from '../useProxmox';
import TaskList from '../components/TaskList';

export default function StorageTasks({ view, multi }: { view: View; multi: boolean }) {
  const { t } = useTranslation('mod:proxmox-ve');
  const [log, setLog] = useState<{ title: string; lines: string[]; exit: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const open = async (k: { instanceId?: string; node: string; upid: string; type: string }) => {
    if (!k.instanceId) return;
    setErr(null);
    try {
      const r = await apiFetch<{ exitstatus: string | null; log: string[] }>(`${base(k.instanceId)}/tasks/${encodeURIComponent(k.node)}/${encodeURIComponent(k.upid)}`);
      setLog({ title: `${t(`tasks.types.${k.type}`, { defaultValue: k.type })} · ${k.node}`, lines: r.log, exit: r.exitstatus });
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'error'); }
  };
  return (
    <div className="flex flex-col gap-4">
      <HudPanel title={t('storage.title')}>
        <table className="w-full text-left text-sm" data-testid="proxmox-storages">
          <thead className="hud-label"><tr><th className="p-2">{t('storage.name')}</th><th className="p-2">{t('storage.type')}</th><th className="p-2">{t('storage.content')}</th><th className="p-2 w-56">{t('storage.usage')}</th></tr></thead>
          <tbody>
            {view.storages.map((s) => (
              <tr key={`${s.instanceId}/${s.id}`} className="border-t border-hud-border/50">
                <td className="p-2">{multi ? `${s.instanceName} · ` : ''}{s.id}{s.shared ? ` (${t('storage.shared')})` : ''}</td>
                <td className="p-2 text-hud-muted">{s.type ?? '—'}</td>
                <td className="p-2 text-hud-muted">{s.content.map((c) => t(`storage.contents.${c}`, { defaultValue: c })).join(', ') || '—'}</td>
                <td className="p-2"><Meter value={s.status === 'available' ? s.pct : null} label={s.id} display={s.status === 'available' ? `${fmtBytes(s.usedB, t)} / ${fmtBytes(s.totalB, t)}` : t('storage.unavailable')} /></td>
              </tr>))}
          </tbody>
        </table>
      </HudPanel>
      <HudPanel title={t('tasks.title')}><TaskList tasks={view.tasks} multi={multi} onSelect={(k) => void open(k)} /></HudPanel>
      {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err)}</p>}
      {log && (
        <HudPanel title={log.title} actions={<button type="button" className="text-xs text-hud-muted hover:text-hud-primary" onClick={() => setLog(null)}>{t('close')}</button>}>
          <pre className="max-h-72 overflow-auto p-3 text-xs" data-testid="proxmox-tasklog">{log.lines.join('\n') || t('none')}</pre>
          {log.exit && <p className="px-3 pb-2 text-xs text-hud-muted">{t('tasks.exit')}: {log.exit}</p>}
        </HudPanel>)}
    </div>
  );
}
