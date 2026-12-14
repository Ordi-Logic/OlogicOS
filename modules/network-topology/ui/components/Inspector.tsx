import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, tm, useOpenWorkspace } from '@ologicos/sdk';
import { fmtBps } from '../layout';
import type { TopoEdge, TopoNode } from '../types';

const Row = ({ k, v }: { k: string; v: React.ReactNode }) => (
  <div className="flex justify-between gap-3 border-b border-hud-border/40 py-1 text-xs"><dt className="text-hud-muted">{k}</dt><dd className="min-w-0 break-all text-right font-mono">{v}</dd></div>
);

/** Panneau HUD : détail d'un nœud ou d'un lien + « Ouvrir dans le module [Nom] » (Workspace ciblé sur l'instance source). */
/** « SG350X-48P • gi1/0/14 • VLAN 10 • 1 Gbps » : point d'attache physique d'un hôte (lien exact port ↔ équipement). */
function attachment(e: TopoEdge, nodes: TopoNode[], t: TFunction): string | null {
  if (!e.attach) return null;
  const sw = nodes.find((n) => n.key === e.attach?.switch);
  const speed = e.kind === 'poe' ? `${e.bandwidth ?? ''} PoE`.trim() : e.bandwidth;
  return [sw?.model || sw?.name, e.attach.port, e.attach.vlan != null ? t('inspector.vlanN', { vlan: e.attach.vlan }) : null, speed].filter(Boolean).join(' • ');
}

export function Inspector({ node, edge, nodes, edges = [], onClose, onImport }: { node?: TopoNode | null; edge?: TopoEdge | null; nodes: TopoNode[]; edges?: TopoEdge[]; onClose: () => void; onImport?: (key: string) => void | Promise<void> }) {
  const { t } = useTranslation('mod:network-topology');
  const open = useOpenWorkspace();
  const name = (k: string) => nodes.find((n) => n.key === k)?.name ?? k;
  const nodeAttach = node ? edges.filter((e) => e.attach && (e.a.node === node.key || e.b.node === node.key)).map((e) => attachment(e, nodes, t)).filter(Boolean) : [];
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
            {typeof node.meta.vendor === 'string' && <Row k={t('inspector.vendor')} v={node.meta.vendor} />}
            {typeof node.meta.hostname === 'string' && <Row k={t('inspector.hostname')} v={node.meta.hostname} />}
            {typeof node.meta.dhcpType === 'string' && <Row k={t('inspector.dhcp')} v={t(`dhcpType.${node.meta.dhcpType}`)} />}
            {nodeAttach.map((a) => <Row key={a} k={t('inspector.attachment')} v={a} />)}
            {node.children > 0 && <Row k={t('inspector.guests')} v={node.children} />}
            {node.meta.discovered === true && <Row k={t('inspector.discoveredBy')} v={Array.isArray(node.meta.discoveredBy) ? node.meta.discoveredBy.join(' + ') : '—'} />}
          </dl>
          {node.meta.discovered === true && node.meta.importable === true && onImport && (
            <Button data-testid="topo-import" onClick={() => void onImport(node.key)}>{t('inspector.import')}</Button>
          )}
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
          {edge.attach && <Row k={t('inspector.attachment')} v={attachment(edge, nodes, t)} />}
          <Row k={t('inspector.kind')} v={t(`kinds.${edge.kind}`)} />
          {edge.discovery && <Row k={t('inspector.discovery')} v={edge.discovery} />}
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
