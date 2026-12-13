import { useTranslation } from 'react-i18next';
import type { Port, PortState } from '../useNetworkDevices';

const LED: Record<PortState, string> = { up: 'bg-hud-ok', down: 'bg-hud-border', disabled: 'bg-hud-danger/70', unknown: 'bg-hud-muted/40' };

function Bolt({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="11" height="11" className={on ? 'text-hud-warn' : 'text-hud-muted'} fill="currentColor" aria-hidden="true"><path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z" /></svg>
  );
}

function PortCell({ port, selected, onSelect }: { port: Port; selected: boolean; onSelect: (n: string) => void }) {
  const { t } = useTranslation('mod:network-devices');
  const sfp = port.media === 'sfp' || port.media === 'sfp+';
  const label = `${port.name} — ${t(`port.state.${port.state}`)}${port.poe.supported && port.poe.oper ? ` — PoE ${port.poe.oper}` : ''}`;
  return (
    <button type="button" data-testid={`nd-port-${port.name}`} data-state={port.state} aria-label={label} aria-pressed={selected} title={label} onClick={() => onSelect(port.name)}
      className={`relative flex flex-col items-center justify-between rounded-sm border bg-hud-surface-strong px-0.5 pb-0.5 pt-1 transition hover:border-hud-primary ${sfp ? 'h-9 w-8' : 'h-10 w-7'} ${port.media === 'combo' ? 'border-dashed' : ''} ${selected ? 'border-hud-accent shadow-hud-glow' : 'border-hud-border'}`}>
      <span className={`block h-1.5 w-3 rounded-[1px] ${LED[port.state]} ${port.state === 'up' && (port.rxBps ?? 0) + (port.txBps ?? 0) > 0 ? 'hud-pulse' : ''}`} aria-hidden="true" />
      <span className="text-[9px] leading-none text-hud-muted">{port.name.replace(/^\D+/, '').split('/').pop()}</span>
      {port.poe.supported && <span className="absolute -right-0.5 -top-0.5" data-testid={`nd-poe-${port.name}`}><Bolt on={port.poe.oper === 'on'} /></span>}
    </button>
  );
}

/** Façade générée depuis le layout du profil : groupes, rôles (WAN routé / accès / uplink / combo), PoE par port. */
export default function Faceplate({ ports, selected, onSelect }: { ports: Port[]; selected: string | null; onSelect: (n: string) => void }) {
  const { t } = useTranslation('mod:network-devices');
  const groups: { id: string; role: Port['role']; media: Port['media']; ports: Port[] }[] = [];
  for (const p of ports) {
    let g = groups.find((x) => x.id === p.group);
    if (!g) { g = { id: p.group, role: p.role, media: p.media, ports: [] }; groups.push(g); }
    g.ports.push(p);
  }
  return (
    <div className="flex flex-wrap items-stretch gap-3 overflow-x-auto rounded-md border border-hud-border bg-hud-surface p-3" data-testid="nd-faceplate" role="group" aria-label={t('faceplate.label')}>
      {groups.map((g) => {
        const two = g.ports.some((p) => p.row === 2) && g.ports.length > 4;
        return (
          <div key={g.id} data-testid={`nd-group-${g.id}`} data-role={g.role} className={`flex flex-col gap-1 rounded border p-1.5 ${g.role === 'wan-routed' ? 'border-hud-accent' : 'border-hud-border/60'}`}>
            <span className="text-[10px] uppercase tracking-wide text-hud-muted">{t(`role.${g.role}`)}</span>
            <div className="grid gap-1" style={{ gridAutoFlow: 'column', gridTemplateRows: `repeat(${two ? 2 : 1}, minmax(0, auto))` }}>
              {g.ports.map((p) => <PortCell key={p.name} port={p} selected={selected === p.name} onSelect={onSelect} />)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
