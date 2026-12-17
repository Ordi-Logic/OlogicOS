import { StorageError } from './errors.js';

/**
 * Chemin logique d'un stockage : relatif à sa racine, séparateur `/`, '' = la racine.
 * Toute entrée (UI, IA, autre module) passe par ici : `..`, octets de contrôle et segments démesurés sont refusés.
 */
export function normalizePath(input) {
  if (input === undefined || input === null) return '';
  if (typeof input !== 'string' || input.length > 4096) throw new StorageError('INVALID_INPUT');
  const parts = input.replaceAll('\\', '/').split('/').filter((s) => s && s !== '.');
  for (const s of parts) checkName(s);
  return parts.join('/');
}

export function checkName(name) {
  // eslint-disable-next-line no-control-regex
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[/\\\x00-\x1f\x7f]/.test(name) || Buffer.byteLength(name) > 255) throw new StorageError('INVALID_INPUT');
  return name;
}

export const join = (...parts) => parts.filter(Boolean).join('/');
export const basename = (p) => p.slice(p.lastIndexOf('/') + 1);
export const dirname = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const isWithin = (parent, child) => parent === '' || child === parent || child.startsWith(`${parent}/`);
