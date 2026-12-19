import { BaseEdge, getBezierPath, useNodes, type EdgeProps } from '@xyflow/react';
import { routeLink } from './geometry';
import type { FlowNode } from './model';

/** Lien de l'éditeur : courbe de ReactFlow, ou trajet orthogonal qui contourne les blocs que la courbe traverserait. */
export function RoutedEdge({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, style, label, labelStyle, labelBgStyle }: EdgeProps) {
  const nodes = useNodes() as FlowNode[];
  const s = { x: sourceX, y: sourceY }; const t = { x: targetX, y: targetY };
  const routed = routeLink(nodes, { source, target }, s, t);
  const [curve, cx, cy] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return <BaseEdge id={id} path={routed?.path ?? curve} labelX={routed?.mid.x ?? cx} labelY={routed?.mid.y ?? cy} markerEnd={markerEnd} style={style} label={label} labelStyle={labelStyle} labelBgStyle={labelBgStyle} />;
}
