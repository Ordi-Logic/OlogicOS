export const MODULE_ID = 'file-editor';
export const base = `/api/modules/${MODULE_ID}`;

export interface Storage { ref: string; name: string; type: string; access: 'read' | 'write' }
export interface Entry { name: string; path: string; type: 'file' | 'dir' | 'link' }
export interface FileData { content: string; hash: string; size: number; access: 'read' | 'write' }
export interface Saved { hash: string; size: number; access: 'read' | 'write' }

export const q = (params: Record<string, string>) => new URLSearchParams(params).toString();
export const join = (...p: string[]) => p.filter(Boolean).join('/');
export const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
