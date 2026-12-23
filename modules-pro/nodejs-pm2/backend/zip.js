// Contrôle d'une archive AVANT son envoi sur la cible : lecture du répertoire central, sans décompression ni dépendance.
import { PmError, MAX_ZIP_BYTES } from './validate.js';

export const MAX_ENTRIES = 20_000;
export const MAX_UNPACKED = 500 * 1024 * 1024;
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const fail = (code = 'invalid_zip') => { throw new PmError(code); };

function checkName(name) {
  if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) fail('unsafe_zip');
}
/** Champ « Unicode Path » (0x7075) : `unzip` l'utilise à la place du nom principal, il doit donc passer les mêmes contrôles. */
function checkExtra(extra) {
  for (let i = 0; i + 4 <= extra.length;) {
    const id = extra.readUInt16LE(i); const len = extra.readUInt16LE(i + 2);
    if (id === 0x7075 && len > 5) checkName(extra.toString('utf8', i + 9, i + 4 + len));
    i += 4 + len;
  }
}

/** inspectZip(buffer) → { root: '' | 'dossier/', entries, size }. Lève PmError (invalid_zip, unsafe_zip, zip_too_big, no_package_json). */
export function inspectZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22 || buf.length > MAX_ZIP_BYTES) fail();
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i -= 1) if (buf.readUInt32LE(i) === EOCD) { end = i; break; }
  if (end < 0) fail();
  const count = buf.readUInt16LE(end + 10);
  const cdSize = buf.readUInt32LE(end + 12);
  let off = buf.readUInt32LE(end + 16);
  if (count === 0xffff || off === 0xffffffff || count > MAX_ENTRIES) fail('zip_too_big');
  if (off + cdSize > end) fail();
  const names = []; let size = 0;
  for (let n = 0; n < count; n += 1) {
    if (off + 46 > end || buf.readUInt32LE(off) !== CENTRAL) fail();
    const madeBy = buf.readUInt8(off + 5);
    if (buf.readUInt16LE(off + 8) & 1) fail(); // entrée chiffrée
    const unpacked = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28); const extraLen = buf.readUInt16LE(off + 30); const commentLen = buf.readUInt16LE(off + 32);
    const mode = buf.readUInt32LE(off + 38) >>> 16;
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    checkName(name);
    checkExtra(buf.subarray(off + 46 + nameLen, off + 46 + nameLen + extraLen));
    if (madeBy === 3 && (mode & 0o170000) === 0o120000) fail('unsafe_zip'); // lien symbolique
    size += unpacked;
    if (size > MAX_UNPACKED) fail('zip_too_big');
    names.push(name);
    off += 46 + nameLen + extraLen + commentLen;
  }
  const files = names.filter((n) => !n.startsWith('__MACOSX/') && !n.endsWith('/'));
  let root = '';
  if (!files.includes('package.json')) {
    const top = files[0]?.split('/')[0];
    if (!top || !/^[A-Za-z0-9_.@ -]+$/.test(top) || top.startsWith('.') || top.startsWith('-') || !files.every((f) => f.startsWith(`${top}/`)) || !files.includes(`${top}/package.json`)) fail('no_package_json');
    root = `${top}/`;
  }
  return { root, entries: names.length, size };
}
