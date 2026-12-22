import { useTranslation } from 'react-i18next';
import { useInstances, type WidgetProps } from '@ologicos/sdk';
import SupplyBar from './components/SupplyBar';
import StateBadge from './components/StateBadge';
import { inkSupplies, usePrinter } from './usePrinters';

function Single({ instanceId, compact }: { instanceId: string; compact: boolean }) {
  const { t } = useTranslation('mod:printers');
  const { data = [] } = useInstances('printers');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s } = usePrinter(instanceId);
  const inks = inkSupplies(s);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="pr-widget">
      <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium">{inst?.name ?? s?.name ?? '—'}</span><StateBadge state={s?.state} /></div>
      <p className="truncate text-xs text-hud-muted">{s?.model || s?.host || ''}</p>
      {s?.lcd?.[0] && <p className="truncate rounded border border-hud-border bg-hud-bg/40 px-2 py-1 font-mono text-xs text-hud-primary" data-testid="pr-lcd">{s.lcd.join(' · ')}</p>}
      {inks.length > 0 && !compact && (
        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5" data-testid="pr-cmyk">
          {inks.map((x) => <SupplyBar key={x.index} supply={x} lowPct={s?.lowPct} compact />)}
        </div>)}
      {s && !inks.length && s.status !== 'down' && <p className="text-xs text-hud-muted">{t('widget.noSupplies')}</p>}
      {s?.status === 'down' && <p className="text-xs text-hud-danger" role="alert">{t('widget.unreachable')}</p>}
    </div>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:printers');
  const { data = [] } = useInstances('printers');
  const list = data.filter((i) => i.enabled && (!ids || ids.includes(i.id)));
  return (
    <div className="flex h-full flex-col gap-1 p-3" data-testid="pr-widget-all">
      {list.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : <div className="hud-instance-list">{list.map((i) => <Row key={i.id} id={i.id} name={i.name} />)}</div>}
    </div>
  );
}
function Row({ id, name }: { id: string; name: string }) {
  const { snapshot: s } = usePrinter(id);
  return <div className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="pr-row"><span className="truncate text-sm">{name}</span><StateBadge state={s?.state} /></div>;
}

export default function Widget({ instanceId, instanceIds, mode, compact = false }: WidgetProps) {
  if (mode === 'aggregate') return <Aggregate ids={instanceIds} />;
  return instanceId ? <Single instanceId={instanceId} compact={compact} /> : null;
}
