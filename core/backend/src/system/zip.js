// Archive ZIP minimale (entrées non compressées), pour de petits ensembles de fichiers tenus en mémoire.
import zlib from 'node:zlib';

const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
/** Repli pour les Node 20 antérieurs à 20.15, sans `zlib.crc32`. */
export const crc32Fallback = (data) => {
  let c = 0xffffffff;
  for (const byte of data) c = TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const crc32 = zlib.crc32 ?? crc32Fallback;

const UTF8 = 0x0800;
const DATE = 0x0021; // 1980-01-01 : deux archives du même contenu sont identiques.

/** `entries` : `[{ name, data }]`, noms relatifs avec `/`. Retourne un Buffer. */
export function zip(entries) {
  const files = []; const index = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const path = Buffer.from(name, 'utf8');
    const content = Buffer.from(data);
    // Champs communs à l'en-tête local et au répertoire central : version, drapeaux, méthode, date, CRC, tailles, nom.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(UTF8, 2);
    common.writeUInt16LE(DATE, 8);
    common.writeUInt32LE(crc32(content), 10);
    common.writeUInt32LE(content.length, 14);
    common.writeUInt32LE(content.length, 18);
    common.writeUInt16LE(path.length, 22);
    const local = Buffer.alloc(4);
    local.writeUInt32LE(0x04034b50, 0);
    files.push(local, common, path, content);
    const central = Buffer.alloc(6);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    const tail = Buffer.alloc(14); // commentaire, disque, attributs (zéro), position de l'en-tête local
    tail.writeUInt32LE(offset, 10);
    index.push(central, common, tail, path);
    offset += 30 + path.length + content.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, end]);
}
