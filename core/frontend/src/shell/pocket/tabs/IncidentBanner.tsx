import { useRef, useState, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../../components/Icon';
import { getModuleUi } from '../../../registry';
import { useOpenWorkspace } from '../../../sdk/workspace';
import { useAuthRoleLocal } from '../roles';
import { useAckIncident, usePocketIncidents } from '../usePocketData';
import type { ModuleIncident } from '../model';

const SWIPE_ACK_PX = 110;
const SEV_CLASS: Record<string, string> = {
  critical: 'border-l-hud-danger text-hud-danger', error: 'border-l-hud-danger text-hud-danger', warning: 'border-l-hud-warn text-hud-warn', info: 'border-l-hud-primary text-hud-primary',
};

function Row({ inc, canAck }: { inc: ModuleIncident; canAck: boolean }) {
  const { t } = useTranslation();
  const ack = useAckIncident();
  const openWorkspace = useOpenWorkspace();
  // Le détail vit dans le Workspace du module, qui reçoit l'identifiant de l'incident par le `prompt` du handoff.
  const hasDetail = !!getModuleUi(inc.moduleId)?.Workspace;
  const swiped = useRef(false);
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  const ackNow = () => { if (!ack.isPending) ack.mutate(inc); };
  const down = (e: PointerEvent) => { swiped.current = false; if (canAck && (e.target as HTMLElement).closest('[data-ack]') === null) start.current = { x: e.clientX, y: e.clientY }; };
  const move = (e: PointerEvent) => {
    const s = start.current; if (!s) return;
    const x = e.clientX - s.x;
    if (Math.abs(e.clientY - s.y) > Math.abs(x)) { start.current = null; setDx(0); return; } // geste vertical = défilement
    if (x > 8) swiped.current = true; // un glissement n'ouvre pas le détail
    setDx(Math.max(0, Math.min(x, 180)));
  };
  const up = () => { const done = dx >= SWIPE_ACK_PX; start.current = null; setDx(0); if (done) ackNow(); };
  const summary = (
    <>
      <span className="hud-label block !text-current">{t(`pocket.incidents.severity.${inc.severity}`, { defaultValue: inc.severity })}</span>
      <span className="block break-words text-sm font-medium text-hud-text">{inc.title}</span>
      {inc.contextLine && <span className="block truncate text-xs text-hud-muted">{inc.contextLine}</span>}
    </>
  );
  return (
    <li data-testid="pocket-incident" style={{ transform: `translateX(${dx}px)`, touchAction: 'pan-y' }}
      className={`hud-glass flex items-center gap-3 rounded-lg border border-hud-border border-l-4 p-3 ${SEV_CLASS[inc.severity] ?? SEV_CLASS.info}`}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { start.current = null; setDx(0); }}>
      <div className="min-w-0 flex-1">
        {hasDetail ? (
          <button type="button" data-testid="pocket-incident-open" className="flex min-h-12 w-full items-center gap-2 text-left"
            onClick={() => { if (!swiped.current) openWorkspace(inc.moduleId, { prompt: inc.id }); }}>
            <span className="min-w-0 flex-1">{summary}</span>
            <Icon name="chevronRight" size={16} />
          </button>
        ) : summary}
        {ack.isError && <p role="alert" className="text-xs text-hud-danger">{t('pocket.incidents.ackError')}</p>}
      </div>
      {canAck && (
        <button data-ack className="inline-flex min-h-12 min-w-20 items-center justify-center gap-1.5 rounded-md border border-hud-accent bg-hud-accent/20 px-4 text-sm font-semibold text-hud-primary disabled:opacity-50"
          disabled={ack.isPending} aria-label={t('pocket.incidents.ackLabel', { title: inc.title })} onClick={ackNow}>
          <Icon name="check" size={16} />{t('pocket.incidents.ack')}
        </button>
      )}
    </li>
  );
}

/** Incidents actifs (modules déclarant `ui.pocket.incidents`) avec acquittement en un geste : bouton large ou glissement vers la droite. */
export function IncidentBanner() {
  const { t } = useTranslation();
  const { incidents, hasSource } = usePocketIncidents();
  const canAck = useAuthRoleLocal(['admin', 'operator']);
  if (!hasSource) return null;
  return (
    <section aria-label={t('pocket.incidents.title')} data-testid="pocket-incidents">
      <h2 className="hud-label mb-2">{t('pocket.incidents.title')}</h2>
      {incidents.length === 0 ? <p className="text-sm text-hud-muted">{t('pocket.incidents.empty')}</p> : (
        <>
          <ul className="flex flex-col gap-2">{incidents.map((i) => <Row key={`${i.moduleId}:${i.id}`} inc={i} canAck={canAck} />)}</ul>
          {canAck && <p className="mt-1 text-xs text-hud-muted">{t('pocket.incidents.swipeHint')}</p>}
        </>
      )}
    </section>
  );
}
