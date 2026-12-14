import { Handle, Position, type NodeProps } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@ologicos/sdk';
import type { TopoNode as N } from '../types';

export interface NodeData extends Record<string, unknown> { node: N; selected?: boolean; onPath?: boolean; found?: boolean; collapsed?: boolean; focus?: 'on' | 'off' | null; onToggle?: (key: string) => void }

const ICON: Record<string, string> = { gateway: 'shield', switch: 'layers', 'wifi-ap': 'globe', hypervisor: 'server', storage: 'box', server: 'server', vm: 'cpu', lxc: 'cpu', endpoint: 'user', iot: 'activity' };
const BORDER: Record<string, string> = { up: 'border-hud-accent', degraded: 'border-hud-warn', down: 'border-hud-danger', unknown: 'border-hud-border', offline: 'border-hud-border border-dashed' };

/** Nœud « verre » : liseré d'état (cyan / ambre / rouge), icône de rôle, IP, repli des invités. */
export function TopoNodeView({ data }: NodeProps) {
  const { t } = useTranslation('mod:network-topology');
  const { node, selected, onPath, found, collapsed, focus, onToggle } = data as NodeData;
  const offline = node.status === 'offline';
  return (
    <div
      data-testid={`topo-node-${node.key}`} data-role={node.role} data-status={node.status}
      className={`w-44 rounded-md border bg-hud-surface-strong/70 px-2 py-1.5 text-hud-text backdrop-blur-sm transition-opacity ${BORDER[node.status] ?? BORDER.unknown} ${selected || found ? 'shadow-hud-glow' : ''} ${onPath ? 'ring-1 ring-hud-accent' : ''} ${node.dim ? 'opacity-30' : focus === 'off' ? 'opacity-40' : offline ? 'opacity-50 grayscale' : ''} ${focus === 'on' ? 'shadow-hud-glow ring-1 ring-hud-primary' : ''} ${node.status === 'down' ? 'hud-pulse' : ''}`}
    >
      <Handle type="target" position={Position.Top} className="!h-1.5 !w-1.5 !border-0 !bg-hud-accent" />
      <div className="flex items-center gap-1.5">
        <span className="text-hud-primary"><Icon name={ICON[node.role] ?? 'box'} size={14} /></span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={node.name}>{node.name}</span>
        {node.children > 0 && (
          <button type="button" className="nodrag rounded border border-hud-border px-1 text-[10px] text-hud-muted hover:text-hud-primary" aria-label={collapsed ? t('node.expand') : t('node.collapse')} aria-expanded={!collapsed} onClick={() => onToggle?.(node.key)}>
            {collapsed ? `+${node.children}` : '−'}
          </button>
        )}
      </div>
      <div className="flex justify-between gap-1 text-[10px] text-hud-muted">
        <span className="truncate">{offline ? t('node.offline') : t(`roles.${node.role}`)}</span>
        <span className="truncate font-mono">{node.ips[0] ?? ''}</span>
      </div>
      <Handle type="source" position={Position.Bottom} className="!h-1.5 !w-1.5 !border-0 !bg-hud-accent" />
    </div>
  );
}
