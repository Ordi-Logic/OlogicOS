export const base = (instanceId: string) => `/api/modules/traefik/instances/${instanceId}`;

export interface Status {
  installed: boolean;
  published: { name: string; url: string }[];
  skipped: { name: string; reason: string }[];
  certs?: { host: string; days: number }[];
  health: { status: 'ok' | 'degraded' | 'down'; errors?: number } | null;
}
export interface Exposure {
  moduleId: string; instanceId: string; instanceName: string; exposeId: string; protocol: string;
  subdomain: string | null; tls: boolean; middlewares: string[]; requested: boolean; canManage: boolean;
  host: string | null; hostOverride: string | null; publicPort: number | null;
}
export interface Obj { kind: 'router' | 'service' | 'middleware'; name: string; spec: { hosts?: string[]; urls?: string[]; service?: string; type?: string; middlewares?: string[] } }
