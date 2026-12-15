import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, inputClass } from '../components/ui';
import { SchemaForm } from '../components/SchemaForm';
import { getModuleUi } from '../registry';
import { tm } from '../i18n';
import { setupFetch, SetupError, type DiscoveredHost, type ScanState } from './api';
import type { WizardInstance, WizardState } from './state';

interface Iface { name: string; address: string; cidr: string }
const HOST_KEYS = ['host', 'hostname', 'ip', 'address', 'ipAddress'];

export function DiscoveryStep({ state, set, container }: { state: WizardState; set: (p: Partial<WizardState>) => void; container: boolean }) {
  const { t } = useTranslation();
  const [ifaces, setIfaces] = useState<Iface[]>([]);
  const [cidr, setCidr] = useState('');
  const [scan, setScan] = useState<ScanState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ host: DiscoveredHost; moduleId: string } | null>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => { void setupFetch<{ interfaces: Iface[] }>('network-scan', { json: {} }).then((r) => { setIfaces(r.interfaces); if (r.interfaces[0]) setCidr((c) => c || r.interfaces[0]!.cidr); }).catch(() => {}); }, []);

  async function start(range: string) {
    setError(null);
    try {
      const { scanId } = await setupFetch<{ scanId: string }>('network-scan', { json: { cidr: range } });
      const poll = async () => {
        const s = await setupFetch<ScanState>(`network-scan/${scanId}`);
        setScan(s);
        if (s.status === 'running') timer.current = setTimeout(() => void poll().catch(() => {}), 1000);
      };
      await poll();
    } catch (e) { setError(t(`wizard.discovery.errors.${e instanceof SetupError ? e.code : 'invalid_cidr'}`, { defaultValue: t('wizard.errors.generic') })); }
  }

  const chosen = (h: DiscoveredHost) => choice[h.ip] ?? h.suggestions[0]?.moduleId;
  const selected = (ip: string) => state.instances.find((i) => i.ip === ip);
  const remove = (ip: string) => set({ instances: state.instances.filter((i) => i.ip !== ip) });

  function save(host: DiscoveredHost, moduleId: string, draft: { name: string; config: Record<string, unknown> }) {
    const inst: WizardInstance = { ip: host.ip, moduleId, name: draft.name, config: draft.config };
    set({ instances: [...state.instances.filter((i) => i.ip !== host.ip), inst] });
    setEditing(null);
  }
  const defaultsFor = (host: DiscoveredHost, moduleId: string) => {
    const fields = getModuleUi(moduleId)?.manifest.instanceConfig.schema ?? [];
    const key = fields.find((f) => HOST_KEYS.includes(f.key))?.key;
    return { name: `${moduleId}-${host.ip}`, config: key ? { [key]: host.ip } : {} };
  };

  const ui = editing ? getModuleUi(editing.moduleId) : undefined;
  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-base font-semibold text-hud-primary">{t('wizard.discovery.heading')}</h2>
      {container && <p className="text-xs text-hud-warn">{t('wizard.discovery.containerNote')}</p>}
      {ifaces.length > 0 && <p className="text-xs text-hud-muted">{t('wizard.discovery.interfaces')} : {ifaces.map((i) => `${i.name} ${i.cidr}`).join(' · ')}</p>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-48 flex-1 flex-col gap-1"><span className="hud-label">{t('wizard.discovery.range')}</span>
          <input className={inputClass} value={cidr} onChange={(e) => setCidr(e.target.value)} placeholder="192.168.1.0/24" aria-describedby="cidr-hint" /></label>
        <Button variant="primary" disabled={!cidr.trim() || scan?.status === 'running'} onClick={() => void start(cidr.trim())}>{ifaces.length && !scan ? t('wizard.discovery.scan') : t('wizard.discovery.go')}</Button>
      </div>
      <p id="cidr-hint" className="-mt-3 text-xs text-hud-muted">{t('wizard.discovery.rangeHint')}</p>
      {error && <p role="alert" className="text-sm text-hud-danger">{error}</p>}
      {scan?.status === 'running' && (
        <div role="status" className="text-sm text-hud-muted">
          {t('wizard.discovery.scanning', { scanned: scan.scanned, total: scan.total })}
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-hud-border"><div className="h-full bg-hud-accent" style={{ width: `${Math.round((scan.scanned / Math.max(scan.total, 1)) * 100)}%` }} /></div>
        </div>
      )}
      {scan && scan.status !== 'running' && scan.hosts.length === 0 && <p className="text-sm text-hud-muted">{t('wizard.discovery.none')}</p>}
      <ul className="flex flex-col gap-2">
        {scan?.hosts.map((h) => {
          const mod = chosen(h);
          const inst = selected(h.ip);
          return (
            <li key={h.ip} className="flex flex-wrap items-center gap-3 rounded-md border border-hud-border p-2.5 text-sm">
              <div className="min-w-40 flex-1">
                <div className="font-mono text-hud-text">{h.ip}</div>
                <div className="text-xs text-hud-muted">{h.title || t('wizard.discovery.ports')} · {h.openPorts.join(', ')}</div>
              </div>
              {h.suggestions.length > 0 ? (
                <>
                  <select aria-label={t('wizard.discovery.type')} className={`${inputClass} !w-auto`} value={mod} onChange={(e) => { setChoice({ ...choice, [h.ip]: e.target.value }); if (inst) remove(h.ip); }}>
                    {h.suggestions.map((s) => <option key={s.moduleId} value={s.moduleId}>{tm(s.moduleId, getModuleUi(s.moduleId)?.manifest.name, s.moduleId)}</option>)}
                  </select>
                  {inst ? (
                    <><span className="text-xs text-hud-ok">✓ {t('wizard.discovery.configured')}</span><Button onClick={() => remove(h.ip)}>✕</Button></>
                  ) : (
                    <Button variant="primary" disabled={!mod || !getModuleUi(mod)} onClick={() => setEditing({ host: h, moduleId: mod! })}>{t('wizard.discovery.select')}</Button>
                  )}
                </>
              ) : <span className="text-xs text-hud-muted">—</span>}
            </li>
          );
        })}
      </ul>
      {editing && ui && (
        <Modal title={`${editing.host.ip} — ${tm(editing.moduleId, ui.manifest.name, editing.moduleId)}`} onClose={() => setEditing(null)}>
          <SchemaForm moduleId={editing.moduleId} manifest={ui.manifest} defaults={defaultsFor(editing.host, editing.moduleId)}
            onSubmit={(d) => save(editing.host, editing.moduleId, d)} onCancel={() => setEditing(null)} />
        </Modal>
      )}
    </div>
  );
}
