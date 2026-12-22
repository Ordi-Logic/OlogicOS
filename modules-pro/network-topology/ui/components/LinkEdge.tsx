import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type EdgeProps } from '@xyflow/react';
import { particleDuration, strokeWidth } from '../layout';
import type { Route } from '../routing';
import type { TopoEdge } from '../types';

export interface EdgeData extends Record<string, unknown> { edge: TopoEdge; onPath?: boolean; animate?: boolean; route?: Route; focus?: 'on' | 'off' | null }
const STROKE: Record<string, string> = { up: 'stroke-hud-accent', degraded: 'stroke-hud-warn', down: 'stroke-hud-danger', unknown: 'stroke-hud-border', offline: 'stroke-hud-border' };
const FILL: Record<string, string> = { up: 'fill-hud-accent', degraded: 'fill-hud-warn', down: 'fill-hud-danger', unknown: 'fill-hud-border', offline: 'fill-hud-border' };

/** Lien animé orthogonal (tracé calculé par `routeEdges`, repli smoothstep) : épaisseur ∝ bande, pointillé Wi-Fi/VPN/virtuel/hors ligne, focus cyan. */
export function LinkEdgeView(props: EdgeProps) {
  const { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected } = props;
  const { edge: e, onPath, animate, route, focus } = data as EdgeData;
  const [fbPath, fbX, fbY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 10 });
  const path = route?.path ?? fbPath; const lx = route?.label.x ?? fbX; const ly = route?.label.y ?? fbY;
  const dashed = e.kind === 'wifi' || e.kind === 'tunnel' || e.kind === 'virtual' || e.offline;
  const dur = animate && !e.offline && focus !== 'off' ? particleDuration(e.rxBps, e.txBps, e.speedMbps) : null;
  const ports = [e.a.port, e.b.port].filter(Boolean).join(' ↔ ');
  const lit = focus === 'on';
  const opacity = e.dim ? 0.15 : focus === 'off' ? 0.25 : lit || onPath || selected ? 1 : e.offline ? 0.45 : 0.8;
  return (
    <>
      <BaseEdge
        id={props.id} path={path} interactionWidth={18}
        className={lit ? 'stroke-hud-primary' : (STROKE[e.offline ? 'offline' : e.status] ?? STROKE.unknown)}
        style={{ strokeWidth: strokeWidth(e.speedMbps) + (selected || onPath || lit ? 1.5 : 0), strokeDasharray: dashed ? '6 5' : undefined, opacity, filter: lit ? 'drop-shadow(0 0 4px var(--hud-primary))' : undefined }}
      />
      {dur && (
        <circle r={3} className={FILL[e.status] ?? FILL.up} data-testid="topo-particle">
          <animateMotion dur={`${dur}s`} repeatCount="indefinite" path={path} />
        </circle>
      )}
      {(ports || e.poeW) && !e.dim && focus !== 'off' && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan pointer-events-none absolute rounded border border-hud-border bg-hud-surface-strong px-1 text-[9px] text-hud-muted"
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }} data-testid="topo-edge-label"
          >
            {ports}{e.poeW ? <span className="ml-1 text-hud-warn">⚡{e.poeW}W</span> : null}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
