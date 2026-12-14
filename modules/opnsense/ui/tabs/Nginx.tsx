import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLive } from '../useOpnsense';
import type { Lookups } from '../proxyFields';
import EntityPanel from '../components/EntityPanel';
import ProxyStatusBar from '../components/ProxyStatusBar';
import SubNav from './SubNav';

const SUBS = ['servers', 'locations', 'upstreams', 'upstream-servers'] as const;
type Sub = (typeof SUBS)[number];
const LIST_KEY: Record<Sub, string> = { servers: 'servers', locations: 'locations', upstreams: 'upstreams', 'upstream-servers': 'servers' };

export default function Nginx({ instanceId, canAct, onChanged }: { instanceId: string; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:opnsense');
  const lookups = useLive<Lookups>(instanceId, '/nginx/lookups');
  const [sub, setSub] = useState<Sub>('servers');
  const [rev, setRev] = useState(0);
  const mutated = () => { setRev((r) => r + 1); lookups.reload(); onChanged(); };

  return (
    <div className="flex flex-col gap-4">
      <ProxyStatusBar instanceId={instanceId} plugin="nginx" canAct={canAct} refreshKey={rev} onApplied={mutated} />
      <SubNav plugin="nginx" items={SUBS} value={sub} onChange={setSub} />
      {lookups.error && <p role="alert" className="text-sm text-hud-danger">{t(`errors.${lookups.error}`, { defaultValue: lookups.error })}</p>}
      <EntityPanel key={sub} instanceId={instanceId} plugin="nginx" seg={sub} listKey={LIST_KEY[sub]} title={t(`sub.nginx.${sub}`)} canAct={canAct} lookups={lookups.data} toggle onMutated={mutated} />
    </div>
  );
}
