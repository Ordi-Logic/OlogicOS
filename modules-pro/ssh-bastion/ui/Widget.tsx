import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, useAuthRole, useModuleEvents, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { MODULE_ID, base, parseQuick, type ActiveSession, type Target } from './api';

export default function Widget({ instanceId, compact }: WidgetProps) {
  const { t } = useTranslation('mod:ssh-bastion');
  const allowed = useAuthRole(['admin', 'operator']);
  const open = useOpenWorkspace();
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [hosts, setHosts] = useState<Target[]>([]);
  const [quick, setQuick] = useState('');
  const [bad, setBad] = useState(false);

  const refresh = useCallback(() => {
    apiFetch<{ sessions: ActiveSession[] }>(`${base}/sessions`).then((r) => setSessions(r.sessions)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!allowed) return;
    refresh();
    Promise.all([apiFetch<{ targets: Target[] }>(`${base}/targets`), apiFetch<{ favorites: string[]; recents: string[] }>(`${base}/prefs`)])
      .then(([tg, p]) => {
        const order = [...p.favorites, ...p.recents.filter((x) => !p.favorites.includes(x))];
        const known = order.map((id) => tg.targets.find((x) => x.id === id)).filter((x): x is Target => !!x);
        setHosts([...known, ...tg.targets.filter((x) => !order.includes(x.id))].slice(0, compact ? 4 : 5));
      }).catch(() => {});
    const id = setInterval(refresh, 15_000);
    return () => clearInterval(id);
  }, [allowed, compact, refresh]);
  useModuleEvents(MODULE_ID, undefined, (e) => { if (e.type.endsWith('session-opened') || e.type.endsWith('session-closed')) refresh(); });

  if (!allowed) return <p className="p-3 text-xs text-hud-muted">{t('forbidden')}</p>;
  const go = (e: FormEvent) => {
    e.preventDefault();
    if (!parseQuick(quick)) { setBad(true); return; }
    setBad(false); open(MODULE_ID, { instanceId, prompt: `quick:${quick.trim()}` }); setQuick('');
  };
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="ssh-widget">
      <p className="text-sm"><span className="text-2xl text-hud-accent" data-testid="ssh-session-count">{sessions.length}</span> <span className="text-hud-muted">{t('widget.sessions', { count: sessions.length })}</span></p>
      <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto">
        {hosts.length === 0 && <li className="text-xs text-hud-muted">{t('widget.none')}</li>}
        {hosts.map((h) => (
          <li key={h.id} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{h.name}<span className="ml-1 text-xs text-hud-muted">{h.host}</span></span>
            <Button onClick={() => open(MODULE_ID, { instanceId, prompt: `target:${h.id}` })} aria-label={t('sidebar.connect', { name: h.name })}>{t('widget.connect')}</Button>
          </li>
        ))}
      </ul>
      {!compact && (
        <form onSubmit={go} className="flex gap-1">
          <input className={inputClass} aria-label={t('widget.quick')} placeholder="user@host:22" value={quick} onChange={(e) => setQuick(e.target.value)} aria-invalid={bad} />
          <Button type="submit" variant="primary">{t('widget.go')}</Button>
        </form>
      )}
      {bad && <p className="text-xs text-hud-danger" role="alert">{t('quick.invalid')}</p>}
    </div>
  );
}
