import { ATTR, align8, filetime } from './wire.js';
import { utf16 } from './crypto.js';

/** Structures d'information de fichier / de dossier / de volume (MS-FSCC). `e` = { name, dir, size, mtime, id }. */
const times = (e, b, o) => { const t = filetime(e.mtime ?? new Date(0)); for (let i = 0; i < 4; i++) b.writeBigUInt64LE(t, o + i * 8); };
export const attrOf = (e, readonly = false) => (e.dir ? ATTR.DIRECTORY : (readonly ? ATTR.READONLY : ATTR.NORMAL));
const alloc = (e) => (e.dir ? 0n : BigInt(Math.ceil((e.size ?? 0) / 4096) * 4096));

export const DIR_CLASSES = { 1: 64, 2: 68, 3: 94, 12: 12, 37: 104, 38: 80 };

/** Une entrée de listage de dossier ; `NextEntryOffset` est posé par l'appelant. */
export function dirEntry(cls, e, index, readonly) {
  const name = utf16(e.name);
  const head = Buffer.alloc(DIR_CLASSES[cls]);
  head.writeUInt32LE(index, 4);
  if (cls === 12) { head.writeUInt32LE(name.length, 8); return Buffer.concat([head, name]); }
  times(e, head, 8);
  head.writeBigUInt64LE(BigInt(e.dir ? 0 : (e.size ?? 0)), 40);
  head.writeBigUInt64LE(alloc(e), 48);
  head.writeUInt32LE(attrOf(e, readonly), 56);
  head.writeUInt32LE(name.length, 60);
  if (cls === 37) head.writeBigUInt64LE(BigInt(e.id ?? 0), 96);
  if (cls === 38) head.writeBigUInt64LE(BigInt(e.id ?? 0), 72);
  return Buffer.concat([head, name]);
}

/** Assemble des entrées dans un tampon borné ; retourne { buf, count }. Les entrées sont alignées sur 8 octets. */
export function packEntries(cls, entries, maxBytes, { readonly, single }) {
  const parts = []; let used = 0; let count = 0;
  for (const e of entries) {
    const raw = dirEntry(cls, e, count + 1, readonly);
    const size = align8(raw.length);
    if (used + size > maxBytes) break;
    const padded = Buffer.alloc(size); raw.copy(padded);
    parts.push(padded); used += size; count++;
    if (single) break;
  }
  for (let i = 0; i < parts.length - 1; i++) parts[i].writeUInt32LE(parts[i].length, 0);
  return { buf: Buffer.concat(parts), count };
}

const basic = (e, ro) => { const b = Buffer.alloc(40); times(e, b, 0); b.writeUInt32LE(attrOf(e, ro), 32); return b; };
const standard = (e, del) => { const b = Buffer.alloc(24); b.writeBigUInt64LE(alloc(e), 0); b.writeBigUInt64LE(BigInt(e.dir ? 0 : (e.size ?? 0)), 8); b.writeUInt32LE(1, 16); b[20] = del ? 1 : 0; b[21] = e.dir ? 1 : 0; return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const nameInfo = (name) => { const n = utf16(name); return Buffer.concat([u32(n.length), n]); };

/** FileInformationClass de QUERY_INFO ; `null` si la classe n'est pas gérée. */
export function fileInfo(cls, e, { readonly = false, deletePending = false, fullName = '' } = {}) {
  switch (cls) {
    case 4: return basic(e, readonly);
    case 5: return standard(e, deletePending);
    case 6: return u64(e.id ?? 0);
    case 7: return u32(0);
    case 8: return u32(0x001f01ff);
    case 9: return nameInfo(`\\${fullName}`);
    case 14: return u64(0);
    case 16: return u32(0);
    case 17: return u32(0);
    case 18: return Buffer.concat([basic(e, readonly), standard(e, deletePending), u64(e.id ?? 0), u32(0), u32(0x001f01ff), u64(0), u32(0), u32(0), nameInfo(`\\${fullName}`)]);
    case 34: { const b = Buffer.alloc(56); times(e, b, 0); b.writeBigUInt64LE(alloc(e), 32); b.writeBigUInt64LE(BigInt(e.dir ? 0 : (e.size ?? 0)), 40); b.writeUInt32LE(attrOf(e, readonly), 48); return b; }
    case 35: { const b = Buffer.alloc(8); b.writeUInt32LE(attrOf(e, readonly), 0); return b; }
    default: return null;
  }
}

const TB = 2n ** 40n;
/** FileSystemInformationClass : volume, taille, périphérique, attributs, taille complète. Espace libre fictif (inconnu des pilotes). */
export function fsInfo(cls, { label = 'OLOGICOS', readonly = false } = {}) {
  switch (cls) {
    case 1: { const l = utf16(label); const b = Buffer.alloc(18); b.writeUInt32LE(0x4f4c4f47, 8); b.writeUInt32LE(l.length, 12); return Buffer.concat([b, l]); }
    case 3: { const b = Buffer.alloc(24); b.writeBigUInt64LE(TB / 4096n, 0); b.writeBigUInt64LE(TB / 4096n, 8); b.writeUInt32LE(1, 16); b.writeUInt32LE(4096, 20); return b; }
    case 4: { const b = Buffer.alloc(8); b.writeUInt32LE(7, 0); b.writeUInt32LE(0x20, 4); return b; }
    case 5: { const n = utf16('NTFS'); const b = Buffer.alloc(12); b.writeUInt32LE(0x2 | 0x4 | (readonly ? 0x80000 : 0), 0); b.writeUInt32LE(255, 4); b.writeUInt32LE(n.length, 8); return Buffer.concat([b, n]); }
    case 7: { const b = Buffer.alloc(32); b.writeBigUInt64LE(TB / 4096n, 0); b.writeBigUInt64LE(TB / 4096n, 8); b.writeBigUInt64LE(TB / 4096n, 16); b.writeUInt32LE(1, 24); b.writeUInt32LE(4096, 28); return b; }
    default: return null;
  }
}
