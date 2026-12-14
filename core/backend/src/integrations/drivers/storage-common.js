import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { IntegrationError } from '../errors.js';
import { safeFilename, safeSegments } from '../net-guard.js';

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export const MAX_LIST = 1000;

/** Chemin logique complet (sans `..`) : `dossier/sous-dossier/fichier`. */
export const logicalPath = (path, filename) => [...safeSegments(path), safeFilename(filename)].join('/');
export const folderSegments = (path) => safeSegments(path);

/** Flux qui échoue (TOO_LARGE) au-delà de `max` octets. */
export const limiter = (max = MAX_UPLOAD_BYTES) => { let n = 0; return new Transform({ transform(chunk, _e, cb) { n += chunk.length; cb(n > max ? new IntegrationError('TOO_LARGE') : null, chunk); } }); };

/** Normalise le corps : Buffer | string | Readable → { stream, buffer? }. */
export function toBody(body) {
  if (Buffer.isBuffer(body) || typeof body === 'string' || body instanceof Uint8Array) {
    const buffer = Buffer.from(body);
    if (buffer.length > MAX_UPLOAD_BYTES) throw new IntegrationError('TOO_LARGE');
    return { buffer, size: buffer.length, stream: () => Readable.from([buffer]) };
  }
  if (body && typeof body.pipe === 'function') return { buffer: null, size: null, stream: () => { const l = limiter(); body.on('error', (e) => l.destroy(e)); return body.pipe(l); } };
  throw new IntegrationError('INVALID_INPUT');
}
export async function streamToBuffer(stream, max = MAX_UPLOAD_BYTES) {
  const chunks = []; let n = 0;
  for await (const c of stream) { n += c.length; if (n > max) throw new IntegrationError('TOO_LARGE'); chunks.push(Buffer.from(c)); }
  return Buffer.concat(chunks);
}
export { pipeline };
const META_KEY = /^[A-Za-z0-9_-]{1,40}$/;
/** Métadonnées utilisateur : clés simples, valeurs scalaires courtes. */
export function cleanMetadata(m) {
  const out = {};
  for (const [k, v] of Object.entries(m ?? {}).slice(0, 20)) if (META_KEY.test(k) && ['string', 'number', 'boolean'].includes(typeof v)) out[k] = typeof v === 'string' ? v.slice(0, 500) : v;
  return out;
}
