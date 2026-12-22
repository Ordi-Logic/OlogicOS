// Lecture et validation de la configuration d'une instance SeaweedFS (aucun secret n'y circule).
export class SwError extends Error { constructor(code, status = 400) { super(code); this.code = code; this.status = status; } }

export const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
export const IDENT_RE = /^[A-Za-z0-9_-]{2,40}$/;
export const REPL_RE = /^[0-2]{3}$/;
export const COLLECTION_RE = /^[A-Za-z0-9._-]{0,63}$/;
export const ACTIONS = ['Read', 'Write', 'List', 'Tagging', 'Admin'];

const url = (v) => {
  if (v === undefined || v === null || v === '') return null;
  let u;
  try { u = new URL(String(v)); } catch { return undefined; }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return undefined;
  return u.origin;
};

export function readConfig(raw = {}) {
  const errors = [];
  const u = (key, req) => { const r = url(raw[key]); if (r === undefined || (req && !r)) errors.push(key.toUpperCase()); return r || null; };
  const masterUrl = u('masterUrl', true);
  const cfg = {
    masterUrl, filerUrl: u('filerUrl'), s3Endpoint: u('s3Endpoint'),
    s3Region: /^[a-z0-9-]{2,30}$/.test(raw.s3Region ?? 'us-east-1') ? (raw.s3Region || 'us-east-1') : 'us-east-1',
    deployMode: ['external', 'docker', 'native'].includes(raw.deployMode) ? raw.deployMode : 'external',
    sshTarget: typeof raw.sshTarget === 'string' ? raw.sshTarget.slice(0, 80) : '',
    containerName: /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(raw.containerName ?? '') ? raw.containerName : 'seaweedfs-server',
    weedPath: /^\/[A-Za-z0-9_./-]{1,100}$/.test(raw.weedPath ?? '') && !raw.weedPath.includes('..') ? raw.weedPath : '/usr/local/bin/weed',
    useSudo: raw.useSudo !== false,
    warnPct: Math.min(Math.max(Number(raw.warnPct) || 80, 1), 99),
    critPct: Math.min(Math.max(Number(raw.critPct) || 90, 1), 100),
  };
  cfg.masterAddr = masterUrl ? new URL(masterUrl).host : null;
  return { cfg, errors };
}
