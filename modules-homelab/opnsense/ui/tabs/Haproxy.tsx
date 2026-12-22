import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { useLive } from '../useOpnsense';
import type { Lookups } from '../proxyFields';
import EntityPanel from '../components/EntityPanel';
import ProxyStatusBar from '../components/ProxyStatusBar';
import PublishWizard from '../components/PublishWizard';
import SubNav from './SubNav';

const SUBS = ['frontends', 'backends', 'servers', 'healthchecks', 'acls', 'rules'] as const;
type Sub = (typeof SUBS)[number];
const TOGGLE: Sub[] = ['frontends', 'backends', 'servers'];

export default function Haproxy({ instanceId, canAct, hasAcme, onChanged }: { instanceId: string; canAct: boolean; hasAcme: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:opnsense');
  const lookups = useLive<Lookups>(instanceId, '/haproxy/lookups');
  const frontends = useLive<{ frontends: { uuid: string; name: string | null }[] }>(instanceId, '/haproxy/frontends');
  const [sub, setSub] = useState<Sub>('frontends');
  const [rev, setRev] = useState(0);
  const [wizard, setWizard] = useState(false);
  const mutated = () => { setRev((r) => r + 1); lookups.reload(); frontends.reload(); onChanged(); };

  return (
    <div className="flex flex-col gap-4">
      <ProxyStatusBar instanceId={instanceId} plugin="haproxy" canAct={canAct} refreshKey={rev} onApplied={mutated} />
      <div className="flex flex-wrap items-center gap-3">
        <SubNav plugin="haproxy" items={SUBS} value={sub} onChange={setSub} />
        {canAct && <Button className="ml-auto" variant="primary" onClick={() => setWizard(true)}>{t('wizard.open')}</Button>}
      </div>
      {lookups.error && <p role="alert" className="text-sm text-hud-danger">{t(`errors.${lookups.error}`, { defaultValue: lookups.error })}</p>}
      <EntityPanel key={sub} instanceId={instanceId} plugin="haproxy" seg={sub} listKey={sub} title={t(`sub.haproxy.${sub}`)} canAct={canAct} lookups={lookups.data}
        toggle={TOGGLE.includes(sub)} onMutated={mutated} />
      {wizard && <PublishWizard instanceId={instanceId} lookups={lookups.data} frontends={frontends.data?.frontends ?? []} hasAcme={hasAcme} onDone={mutated} onCancel={() => setWizard(false)} />}
    </div>
  );
}
