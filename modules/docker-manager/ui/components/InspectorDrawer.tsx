import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, IconButton, useAuthRole } from '@ologicos/sdk';
import { ctrBase, errText } from '../useDocker';

interface Env { key: string; value: string; sensitive: boolean }
interface Inspect {
  name: string; image: string | null; state: string | null; restartCount: number; restartPolicy: { name: string; maximumRetryCount: number };
  health: { status: string; failingStreak: number; lastOutput: string } | null; mounts: { type: string; name: string | null; source: string | null; destination: string; rw: boolean }[];
  networks: { name: string; ip: string | null; gateway: string | null; aliases: string[] }[]; ports: { container: string; bindings: string[] }[];
  labels: Record<string, string>; env: Env[]; cmd: string[] | null; workingDir: string | null; user: string | null; revealed: boolean; raw: unknown;
}

/** Tiroir latéral d'inspection : valeurs d'environnement sensibles masquées PAR LE SERVEUR ; l'œil (admin) redemande les valeurs au serveur. */
export default function InspectorDrawer({ instanceId, containerId, onClose }: { instanceId: string; containerId: string; onClose: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const isAdmin = useAuthRole(['admin']);
  const [data, setData] = useState<Inspect | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reveal, setReveal] = useState(false);

  useEffect(() => {
    let off = false; setErr(null);
    apiFetch<Inspect>(`${ctrBase(instanceId, containerId)}/inspect${reveal ? '?reveal=true' : ''}`)
      .then((r) => { if (!off) setData(r); }).catch((e: { message?: string }) => { if (!off) setErr(e.message ?? 'error'); });
    return () => { off = true; };
  }, [instanceId, containerId, reveal]);
  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);

  const sec = 'mb-1 mt-3 text-xs uppercase tracking-wide text-hud-muted';
  return (
    <aside role="complementary" aria-label={t('inspect.title')} data-testid="dm-drawer" className="absolute inset-y-0 right-0 z-40 flex w-full max-w-md flex-col bg-hud-surface-strong backdrop-blur-md border-l border-hud-border shadow-hud-window">
      <header className="flex items-center justify-between gap-2 border-b border-hud-border px-4 py-2">
        <h3 className="truncate text-hud-primary">{t('inspect.title')}{data ? ` · ${data.name}` : ''}</h3>
        <IconButton icon="x" label={t('inspect.close')} onClick={onClose} data-testid="dm-drawer-close" />
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-2 text-sm">
        {err && <p role="alert" className="text-hud-danger">{errText(t, err)}</p>}
        {!data && !err && <p className="text-hud-muted">{t('loading')}</p>}
        {data && (
          <>
            <p className="text-xs text-hud-muted">{data.image} · {data.state} · {t('inspect.restartPolicy')}: {data.restartPolicy.name}{data.restartPolicy.maximumRetryCount ? `:${data.restartPolicy.maximumRetryCount}` : ''} · {t('containers.restarts', { count: data.restartCount })}</p>
            {data.health && <p className={`mt-1 text-xs ${data.health.status === 'healthy' ? 'text-hud-ok' : 'text-hud-danger'}`}>{t(`health.${data.health.status}`, { defaultValue: data.health.status })}{data.health.failingStreak ? ` · ${data.health.failingStreak}` : ''}</p>}

            <h4 className={sec}>{t('inspect.mounts')}</h4>
            <ul data-testid="dm-mounts" className="flex flex-col gap-1">
              {data.mounts.length === 0 && <li className="text-hud-muted">—</li>}
              {data.mounts.map((m) => <li key={m.destination} className="font-mono text-xs"><span className="text-hud-primary">{m.name ?? m.source}</span> → {m.destination} <span className="text-hud-muted">({m.type}{m.rw ? '' : `, ${t('inspect.readOnly')}`})</span></li>)}
            </ul>

            <h4 className={`${sec} flex items-center justify-between`}>{t('inspect.env')}
              {isAdmin && <Button className="px-2 py-0.5 text-xs" data-testid="dm-reveal" aria-pressed={reveal} onClick={() => setReveal((r) => !r)}>{reveal ? t('inspect.hide') : t('inspect.reveal')}</Button>}
            </h4>
            <ul data-testid="dm-env" className="flex flex-col gap-0.5">
              {data.env.length === 0 && <li className="text-hud-muted">—</li>}
              {data.env.map((e, i) => <li key={`${e.key}${i}`} className="break-all font-mono text-xs"><span className="text-hud-primary">{e.key}</span>=<span className={e.sensitive && !data.revealed ? 'text-hud-muted' : ''} data-masked={e.sensitive && !data.revealed}>{e.value}</span></li>)}
            </ul>

            <h4 className={sec}>{t('inspect.network')}</h4>
            <ul className="flex flex-col gap-0.5">
              {data.networks.map((n) => <li key={n.name} className="font-mono text-xs"><span className="text-hud-primary">{n.name}</span> {n.ip ?? '—'}{n.gateway ? ` (gw ${n.gateway})` : ''}</li>)}
              {data.ports.flatMap((p) => p.bindings.map((b) => <li key={`${p.container}${b}`} className="font-mono text-xs">{b} → {p.container}</li>))}
            </ul>

            <h4 className={sec}>{t('inspect.labels')}</h4>
            <ul className="flex flex-col gap-0.5">{Object.entries(data.labels).map(([k, v]) => <li key={k} className="break-all font-mono text-xs"><span className="text-hud-primary">{k}</span>={v}</li>)}</ul>

            <details className="mt-3"><summary className="cursor-pointer text-xs text-hud-muted">{t('inspect.raw')}</summary>
              <pre data-testid="dm-raw" className="mt-2 max-h-80 overflow-auto rounded border border-hud-border bg-hud-bg p-2 font-mono text-xs">{JSON.stringify(data.raw, null, 2)}</pre></details>
          </>)}
      </div>
    </aside>
  );
}
