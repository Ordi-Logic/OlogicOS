export type Role = 'gateway' | 'switch' | 'wifi-ap' | 'hypervisor' | 'storage' | 'server' | 'vm' | 'lxc' | 'endpoint' | 'iot';
export type Health = 'up' | 'degraded' | 'down' | 'unknown' | 'offline';
export type LayoutMode = 'hierarchical' | 'radial' | 'custom';

export interface TopoNode {
  key: string; role: Role; name: string; macs: string[]; ips: string[]; model: string | null; status: Health; level: number | null;
  vlans: (string | number)[]; sources: { moduleId: string; instanceId: string; label?: string }[]; meta: Record<string, unknown>;
  parent: string | null; children: number; manual: boolean; dim?: boolean;
}
export interface TopoEdge {
  id: string; a: { node: string; port: string | null }; b: { node: string; port: string | null };
  kind: 'access' | 'trunk' | 'poe' | 'wifi' | 'tunnel' | 'virtual'; status: Health; speedMbps: number | null; bandwidth: string | null;
  vlans: (string | number)[]; poeW: number | null; rxBps: number | null; txBps: number | null; confidence: 'low' | 'medium' | 'high';
  attach?: { switch: string; port: string; vlan: number | null; hostname: string | null; ip: string | null };
  protocols?: ('LLDP' | 'CDP')[]; discovery?: string; band?: string | null; rssi?: number | null; label?: string | null; manual?: boolean; lag?: string; dim?: boolean; offline?: boolean; sources: string[];
}
export interface Anomaly { code: string; node?: string; edge?: string; ip?: string; severity: string }
export interface Summary {
  nodes: number; roles: Record<string, number>; links: { total: number; up: number; degraded: number; down: number }; poeTotalW: number; anomalyCount: number; anomalies: Anomaly[];
}
export interface TopoGraph { nodes: TopoNode[]; edges: TopoEdge[]; anomalies: Anomaly[]; vlans: string[]; summary: Summary; builtAt: number | null; failedSources?: string[] }
export interface Pos { x: number; y: number; pinned?: boolean }
export interface LayoutDoc { _id?: string; positions: Record<string, Pos>; manualNodes: { key: string; label: string; role: Role }[]; manualEdges: { a: string; b: string; aPort?: string | null; bPort?: string | null; kind?: string; label?: string | null }[]; groups: unknown[]; collapsed: string[]; layoutMode: LayoutMode; rev: number }
