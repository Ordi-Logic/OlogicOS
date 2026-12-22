import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, inputClass, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import HostDrawer from './components/HostDrawer';
import Inventory from './tabs/Inventory';
import Matrix from './tabs/Matrix';
import Changes from './tabs/Changes';
import AdHoc from './tabs/AdHoc';
import Services from './tabs/Services';
import OuiStatus from './components/OuiStatus';
import { applyFilter, startScans, useInventory, useScanProgress, useServices, MODULE, type FilterKey, type Host } from './useScanner';

const TABS = ['services', 'inventory', 'matrix', 'changes', 'adhoc'] as const;
type Tab = (typeof TABS)[number];
const FILTERS: FilterKey[] = ['all', 'online', 'untrusted', 'risky'];

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:network-scanner');
  const { data = [] } = useInstances(MODULE);
  const canAct = useAuthRole(['admin', 'operator']);
  const [picked, setPicked] = useState<string | undefined>(initialInstanceId);
  const [tab, setTab] = useState<Tab>('services');
  const [profile, setProfile] = useState<'ologicos' | 'full'>('ologicos');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Host | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const enabled = data.filter((i) => i.enabled);
  const ids = useMemo(() => (picked ? [picked] : enabled.map((i) => i.id)), [picked, enabled.map((i) => i.id).join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const rangeNames = useMemo(() => Object.fromEntries(data.map((i) => [i.id, i.name])), [data]);
  const { hosts, setHosts, loaded, error } = useInventory(ids);
  const { running, percent, scannedHosts, totalHosts, servicesFound, markStarted } = useScanProgress(ids);
  const { services, modules, loaded: servicesLoaded, reload: reloadServices } = useServices(ids);
  const shown = useMemo(() => applyFilter(hosts, filter, q), [hosts, filter, q]);

  const scanNow = async () => {
    setNotice(null);
    const err = await startScans(ids, markStarted, profile);
    setNotice(err ? { ok: false, text: t(`errors.${err}`, { defaultValue: t('errors.error') }) } : { ok: true, text: t('scan.started') });
  };
  const onSaved = (h: Host) => { setHosts((cur) => cur.map((x) => (x.instanceId === h.instanceId && x.ip === h.ip ? h : x))); setSelected(h); };

  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId={MODULE} value={picked} onChange={setPicked} allowAll /></div>
        {canAct && (
          <select className={inputClass} aria-label={t('scan.profile.label')} value={profile} onChange={(e) => setProfile(e.target.value as 'ologicos' | 'full')} disabled={running}>
            <option value="ologicos">{t('scan.profile.ologicos')}</option><option value="full">{t('scan.profile.full')}</option>
          </select>)}
        {canAct && <Button variant="primary" disabled={running || ids.length === 0} onClick={() => void scanNow()}>{t('scan.now')}</Button>}
        {running && (
          <div className="flex min-w-48 flex-1 items-center gap-2" data-testid="scan-progress">
            <div role="progressbar" aria-label={t('scan.progress')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-2 flex-1 overflow-hidden rounded bg-hud-border">
              <div className="h-full bg-hud-accent transition-all" style={{ width: `${percent}%` }} />
            </div>
            <span className="text-xs tabular-nums text-hud-muted">{totalHosts > 0 ? t('scan.runningDetail', { percent, scanned: scannedHosts, total: totalHosts, services: servicesFound }) : t('scan.running', { percent })}</span>
          </div>
        )}
        {notice && <span role="status" className={`text-sm ${notice.ok ? 'text-hud-ok' : 'text-hud-danger'}`}>{notice.text}</span>}
      </div>

      {ids.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : (
        <>
          {tab !== 'services' && <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('filters.label')}>
            {FILTERS.map((k) => (
              <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}
                className={`rounded-full border px-3 py-0.5 text-sm ${filter === k ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted hover:text-hud-text'}`}>{t(`filters.${k}`)}</button>))}
            <input className={`${inputClass} ml-auto w-64`} type="search" aria-label={t('filters.search')} placeholder={t('filters.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>}
          <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-hud-border">
            {TABS.map((k) => (
              <button key={k} role="tab" type="button" id={`ns-tab-${k}`} aria-selected={tab === k} aria-controls="ns-panel"
                className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
          </div>
          <div id="ns-panel" role="tabpanel" aria-labelledby={`ns-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
            {error && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
            {tab === 'services' ? (servicesLoaded ? <Services services={services} modules={modules} rangeNames={rangeNames} canAct={canAct} onChanged={() => void reloadServices()} /> : <p className="text-sm text-hud-muted">{t('loading')}</p>)
              : tab === 'adhoc' ? <AdHoc canAct={canAct} />
              : tab === 'changes' ? <Changes ids={ids} rangeNames={rangeNames} />
              : !loaded ? <p className="text-sm text-hud-muted">{t('loading')}</p>
              : tab === 'matrix' ? <Matrix hosts={shown} onSelect={setSelected} />
              : <Inventory hosts={shown} rangeNames={rangeNames} onSelect={setSelected} />}
          </div>
        </>
      )}
      <OuiStatus canAct={canAct} />
      {selected && <HostDrawer host={selected} canAct={canAct} onClose={() => setSelected(null)} onSaved={onSaved} />}
    </div>
  );
}
