import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, tm, useAuthRole, useOpenInstanceCreator } from '@ologicos/sdk';
import { setServiceIgnored, type Service, type ServiceStatus } from '../useScanner';

type StatusFilter = 'all' | ServiceStatus;
const FILTERS: StatusFilter[] = ['unmanaged', 'managed', 'ignored', 'all'];
const BADGE: Record<ServiceStatus, string> = {
  unmanaged: 'border-hud-accent text-hud-primary shadow-hud-glow',
  managed: 'border-hud-ok text-hud-ok',
  ignored: 'border-hud-border text-hud-muted',
};

interface Props { services: Service[]; modules: Record<string, string>; rangeNames: Record<string, string>; canAct: boolean; onChanged: () => void }

/** Vue « Par services détectés » : regroupée par module OlogicOS, filtrable Nouveaux / Supervisés / Ignorés. */
export default function Services({ services, modules, rangeNames, canAct, onChanged }: Props) {
  const { t } = useTranslation('mod:network-scanner');
  const isAdmin = useAuthRole(['admin']);
  const openCreator = useOpenInstanceCreator();
  const [filter, setFilter] = useState<StatusFilter>('unmanaged');
  const [busy, setBusy] = useState<string | null>(null);
  const multi = Object.keys(rangeNames).length > 1;

  const counts = useMemo(() => ({ all: services.length, unmanaged: services.filter((s) => s.status === 'unmanaged').length, managed: services.filter((s) => s.status === 'managed').length, ignored: services.filter((s) => s.status === 'ignored').length }), [services]);
  const groups = useMemo(() => {
    const shown = services.filter((s) => filter === 'all' || s.status === filter);
    const by = new Map<string, Service[]>();
    for (const s of shown) by.set(s.targetModuleId, [...(by.get(s.targetModuleId) ?? []), s]);
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [services, filter]);

  const toggleIgnore = async (s: Service) => {
    setBusy(`${s.instanceId}:${s.ip}:${s.port}:${s.targetModuleId}`);
    try { await setServiceIgnored(s, s.status !== 'ignored'); onChanged(); } finally { setBusy(null); }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="services">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('services.filterLabel')}>
        {FILTERS.map((k) => (
          <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}
            className={`rounded-full border px-3 py-0.5 text-sm ${filter === k ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted hover:text-hud-text'}`}>
            {t(`services.filter.${k}`)} <span className="tabular-nums">({counts[k]})</span>
          </button>))}
      </div>
      {!groups.length && <p className="text-sm text-hud-muted" data-testid="services-empty">{t('services.none')}</p>}
      {groups.map(([moduleId, list]) => (
        <section key={moduleId} aria-label={tm(moduleId, modules[moduleId], moduleId)} data-testid={`services-group-${moduleId}`}>
          <h3 className="mb-1 text-sm text-hud-primary">{tm(moduleId, modules[moduleId], moduleId)} <span className="text-xs text-hud-muted">({list.length})</span></h3>
          <table className="w-full table-fixed text-left text-sm">
            <colgroup><col className="w-[28%]" /><col className="w-[30%]" /><col className="w-[22%]" /><col className="w-[20%]" /></colgroup>
            <thead className="text-xs text-hud-muted">
              <tr>
                <th className="px-2 py-1 font-normal">{t('services.col.host')}</th><th className="px-2 py-1 font-normal">{t('services.col.service')}</th>
                <th className="px-2 py-1 font-normal">{t('services.col.status')}</th><th className="px-2 py-1 font-normal"><span className="sr-only">{t('services.col.actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={`${s.instanceId}-${s.ip}-${s.port}`} className="border-t border-hud-border/50" data-testid="service-row">
                  <td className="break-all px-2 py-1.5 tabular-nums">{s.ip}:{s.port}
                    {(s.hostname || multi) && <span className="block text-xs text-hud-muted">{[s.hostname, multi ? rangeNames[s.instanceId] : null].filter(Boolean).join(' · ')}</span>}
                  </td>
                  <td className="px-2 py-1.5">{s.app}{s.version && <span className="ml-1 text-xs text-hud-muted">{s.version}</span>}
                    {s.confidence === 'low' && <span className="block text-xs text-hud-warn">{t('services.lowConfidence')}</span>}
                  </td>
                  <td className="px-2 py-1.5">
                    <span className={`inline-block rounded border px-2 py-0.5 text-xs ${BADGE[s.status]}`} data-testid={`service-status-${s.status}`}>{t(`services.status.${s.status}`)}</span>
                    {s.managedBy && <span className="block text-xs text-hud-muted">{t('services.managedAs', { name: s.managedBy.name })}</span>}
                  </td>
                  <td className="px-2 py-1.5 text-right"><span className="inline-flex flex-wrap justify-end gap-1">
                    {s.status === 'unmanaged' && isAdmin && (
                      <Button variant="primary" onClick={() => openCreator(s.targetModuleId, s.prefill)}>{t('services.configure')}</Button>)}
                    {canAct && s.status !== 'managed' && (
                      <Button disabled={busy !== null} onClick={() => void toggleIgnore(s)}>{s.status === 'ignored' ? t('services.restore') : t('services.ignore')}</Button>)}
                  </span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
