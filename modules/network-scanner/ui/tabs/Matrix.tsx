import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { riskClass } from '../components/PortBadge';
import { displayName, type Host } from '../useScanner';

interface Row { port: number; serviceName: string; category: string; risk: Host['openPorts'][number]['riskLevel']; hosts: { host: Host; app: string | null }[] }

/** « Qui expose quoi » : une section par port, hôtes en ligne uniquement, les plus exposés d'abord. */
export default function Matrix({ hosts, onSelect }: { hosts: Host[]; onSelect: (h: Host) => void }) {
  const { t } = useTranslation('mod:network-scanner');
  const rows = useMemo(() => {
    const map = new Map<number, Row>();
    for (const h of hosts) {
      if (h.status !== 'online') continue;
      for (const p of h.openPorts) {
        const r: Row = map.get(p.port) ?? { port: p.port, serviceName: p.serviceName, category: p.category, risk: p.riskLevel, hosts: [] };
        r.hosts.push({ host: h, app: p.detectedApp });
        map.set(p.port, r);
      }
    }
    return [...map.values()].sort((a, b) => b.hosts.length - a.hosts.length || a.port - b.port);
  }, [hosts]);
  if (!rows.length) return <p className="text-sm text-hud-muted">{t('matrix.none')}</p>;
  return (
    <div className="flex flex-col gap-3" data-testid="matrix">
      {rows.map((r) => (
        <section key={r.port} className="rounded border border-hud-border p-3" data-testid="matrix-row">
          <header className="mb-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="tabular-nums text-hud-primary">{r.port}</span><span>{r.serviceName === 'unknown' ? t('host.unknownService') : r.serviceName}</span>
            <span className={`rounded border px-1 text-xs ${riskClass[r.risk]}`}>{t(`risk.${r.risk}`)}</span>
            <span className="text-xs text-hud-muted">{t(`category.${r.category}`, { defaultValue: r.category })}</span>
            <span className="ml-auto text-xs text-hud-muted">{t('matrix.hosts', { count: r.hosts.length })}</span>
          </header>
          <p className="mb-2 text-xs text-hud-muted">{t(`ports.${r.port}`, { defaultValue: '' })}</p>
          <ul className="flex flex-wrap gap-2">
            {r.hosts.map(({ host, app }) => (
              <li key={`${host.instanceId}-${host.ip}`}>
                <button type="button" className="inline-flex items-center gap-2 rounded border border-hud-border px-2 py-0.5 text-xs hover:bg-hud-accent/10" onClick={() => onSelect(host)}>
                  <span className="tabular-nums">{host.ip}</span>
                  {(displayName(host) || app) && <span className="text-hud-muted">{displayName(host) || app}</span>}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="text-xs text-hud-muted">{t('matrix.udpNote')}</p>
    </div>
  );
}
