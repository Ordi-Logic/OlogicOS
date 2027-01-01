import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances, useOpenWorkspace } from '@ologicos/sdk';
import { UpdateBadge } from '../components/UpdateBadge';
import { MODULE, useHost, type Updates } from '../useHost';

/** Rang d'affichage : sécurité, redémarrage, autres mises à jour, état inconnu, à jour. */
const rank = (u: Updates | null, reboot: boolean) => ((u?.security ?? 0) > 0 ? 0 : reboot ? 1 : (u?.total ?? 0) > 0 ? 2 : !u || u.manager === null ? 3 : 4);

function Host({ id, name }: { id: string; name: string }) {
  const { snapshot, updates, status } = useHost(id);
  const open = useOpenWorkspace();
  const reboot = snapshot?.rebootRequired === true;
  return (
    <li className="flex flex-col gap-1 border-t border-hud-border/50 py-1.5" style={{ order: rank(updates, reboot) }} data-testid="lhm-fleet-row">
      <button type="button" className="flex items-center gap-2 text-left text-sm hover:text-hud-accent" onClick={() => open(MODULE, { instanceId: id })}>
        <StatusDot status={status} label={false} /><span className="truncate">{name}</span>
      </button>
      <UpdateBadge updates={updates} reboot={reboot} />
    </li>
  );
}

/** Mises à jour en attente sur les hôtes choisis, les plus urgents en premier. */
export default function FleetUpdates({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const { data = [] } = useInstances(MODULE);
  const list = data.filter((i) => i.enabled && (!ids || ids.includes(i.id)));
  if (!list.length) return <p className="p-3 text-sm text-hud-muted">{t('widget.noHost')}</p>;
  return (
    <ul className="hud-instance-list flex h-full flex-col overflow-auto p-3" data-testid="lhm-fleet">
      {list.map((i) => <Host key={i.id} id={i.id} name={i.name} />)}
    </ul>
  );
}
