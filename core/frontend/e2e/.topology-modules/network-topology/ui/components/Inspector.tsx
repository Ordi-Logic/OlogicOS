import { useTranslation } from 'react-i18next';
import { Button, IconButton, tm, useOpenWorkspace } from '@ologicos/sdk';
import { fmtBps } from '../layout';
import type { TopoEdge, TopoNode } from '../types';

const Row = ({ k, v }: { k: string; v: React.ReactNode }) => (
  <div className="flex justify-between gap-3 border-b border-hud-border/40 py-1 text-xs"><dt className="text-hud-muted">{k}</dt><dd className="min-w-0 break-all text-right font-mono">{v}</dd></div>
);

/** Panneau HUD : détail d'un nœud ou d'un lien + « Ouvrir dans le module [Nom] » (Workspace ciblé sur l'instance source). */
export function Inspector({ node, edge, nodes, onClose }: { node?: TopoNode | null; edge?: TopoEdge | null; nodes: TopoNode[]; onClose: () => void }) {
  const { t } = useTranslation('mod:network-topology');
  const open = useOpenWorkspace();
  const name = (k: string) => nodes.find((n) => n.key === k)?.name ?? k;
  return (
    <aside className="flex w-72 shrink-0 flex-col gap-2 overflow-auto border-l border-hud-border bg-hud-surface-strong p-3 text-hud-text" data-testid="topo-inspector" aria-label={t('inspector.title')}>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-hud-primary">{node ? node.name : edge ? t('inspector.link') : t('inspector.title')}</h3>
        <IconButton label={t('inspector.close')} icon="x" onClick={onClose} />
      </div>
      {node && (
        <>
          <dl>
            <Row k={t('inspector.role')} v={t(`roles.${node.role}`)} />
            <Row k={t('inspector.status')} v={t(`health.${node.status}`)} />
            <Row k={t('inspector.ip')} v={node.ips.join(', ') || '—'} />
            <Row k={t('inspector.mac')} v={node.macs.join(', ') || '—'} />
            {node.model && <Row k={t('inspector.model')} v={node.model} />}
            <Row k={t('inspector.vlans')} v={node.vlans.join(', ') || '—'} />
            {node.children > 0 && <Row k={t('inspector.guests')} v={node.children} />}
          </dl>
          {node.sources.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-hud-muted">{t('inspector.openIn')}</span>
              {node.sources.map((s) => (
                <Button key={`${s.moduleId}:${s.instanceId}`} onClick={() => open(s.moduleId, { instanceId: s.instanceId })}>
                  {t('inspector.openModule', { name: tm(s.moduleId, 'module.name', s.moduleId) })}{s.label ? ` · ${s.label}` : ''}
                </Button>
              ))}
            </div>
          )}
        </>
      )}
      {edge && (
        <dl>
          <Row k={t('inspector.endpoints')} v={`${name(edge.a.node)} ↔ ${name(edge.b.node)}`} />
          <Row k={t('inspector.ports')} v={[edge.a.port, edge.b.port].filter(Boolean).join(' ↔ ') || '—'} />
          <Row k={t('inspector.kind')} v={t(`kinds.${edge.kind}`)} />
          <Row k={t('inspector.status')} v={t(`health.${edge.status}`)} />
          <Row k={t('inspector.speed')} v={edge.bandwidth ?? '—'} />
          <Row k={t('inspector.rx')} v={fmtBps(edge.rxBps)} />
          <Row k={t('inspector.tx')} v={fmtBps(edge.txBps)} />
          <Row k={t('inspector.vlans')} v={edge.vlans.join(', ') || '—'} />
          {edge.poeW != null && <Row k={t('inspector.poe')} v={`${edge.poeW} W`} />}
          {edge.band && <Row k={t('inspector.band')} v={`${edge.band}${edge.rssi != null ? ` · ${edge.rssi} dBm` : ''}`} />}
          {edge.lag && <Row k={t('inspector.lag')} v={edge.lag} />}
          <Row k={t('inspector.confidence')} v={t(`confidence.${edge.confidence}`)} />
        </dl>
      )}
    </aside>
  );
}
