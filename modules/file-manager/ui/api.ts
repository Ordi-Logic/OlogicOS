export const MODULE_ID = 'file-manager';
export const base = `/api/modules/${MODULE_ID}`;

export type Access = 'none' | 'read' | 'write';
export interface Storage { ref: string; kind: 'module' | 'system' | 'ssh' | 'mount'; name: string; type: string; access: Access }
export interface Entry { name: string; path: string; type: 'file' | 'dir' | 'link'; size: number | null; modifiedAt: string | null }
export type Conflict = 'error' | 'skip' | 'overwrite' | 'rename';
export interface Transfer {
  id: string; move: boolean; status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';
  from: { storage: string }; to: { storage: string }; items: { from: string; to: string }[];
  files: number; bytes: number; skipped: number; error: string | null; createdAt: string;
  current: { index: number; totalFiles: number; totalBytes: number; bytes: number } | null;
}

export const q = (params: Record<string, string>) => new URLSearchParams(params).toString();
export const join = (...p: string[]) => p.filter(Boolean).join('/');
export const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

export function formatSize(n: number | null, lang: string): string {
  if (n === null) return '—';
  const units = lang.startsWith('fr') ? ['o', 'Ko', 'Mo', 'Go', 'To'] : ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: i ? 1 : 0 }).format(v)} ${units[i]}`;
}
export const formatDate = (d: string | null, lang: string) => (d ? new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(d)) : '—');
