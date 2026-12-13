import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type EdgeProps } from '@xyflow/react';
import { particleDuration, strokeWidth } from '../layout';
import type { TopoEdge } from '../types';

export interface EdgeData extends Record<string, unknown> { edge: TopoEdge; onPath?: boolean; animate?: boolean }
const STROKE: Record<string, string> = { up: 'stroke-hud-accent', degraded: 'stroke-hud-warn', down: 'stroke-hud-danger', unknown: 'stroke-hud-border' };
const FILL: Record<string, string> = { up: 'fill-hud-accent', degraded: 'fill-hud-warn', down: 'fill-hud-danger', unknown: 'fill-hud-border' };

/** Lien animé : épaisseur ∝ bande, pointillé Wi-Fi/VPN/virtuel, particule ∝ trafic, badge de ports, éclair PoE. */
export function LinkEdgeView(props: EdgeProps) {
  const { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected } = props;
  const { edge: e, onPath, animate } = data as EdgeData;
  const [path, lx, ly] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 10 });
  const dashed = e.kind === 'wifi' || e.kind === 'tunnel' || e.kind === 'virtual';
  const dur = animate ? particleDuration(e.rxBps, e.txBps, e.speedMbps) : null;
  const ports = [e.a.port, e.b.port].filter(Boolean).join(' ↔ ');
  return (
    <>
      <BaseEdge
        id={props.id} path={path} interactionWidth={18}
        className={STROKE[e.status] ?? STROKE.unknown}
        style={{ strokeWidth: strokeWidth(e.speedMbps) + (selected || onPath ? 1.5 : 0), strokeDasharray: dashed ? '6 5' : undefined, opacity: e.dim ? 0.15 : onPath || selected ? 1 : 0.8 }}
      />
      {dur && (
        <circle r={3} className={FILL[e.status] ?? FILL.up} data-testid="topo-particle">
          <animateMotion dur={`${dur}s`} repeatCount="indefinite" path={path} />
        </circle>
      )}
      {(ports || e.poeW) && !e.dim && (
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
