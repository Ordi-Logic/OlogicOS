import { createHmac, createHash } from 'node:crypto';

// File handles NFSv3 (≤ 64 octets) : `[type][export u16][mac 8][chemin]`.
//  - type 1 : chemin court (≤ 53 octets) porté par le handle → sans état, identique sur tous les nœuds (failover / réplication) ;
//  - type 2 : chemin long, retrouvé dans une table LRU par la balise (STALE après un redémarrage, le client rouvre alors par LOOKUP).
// La balise lie export et chemin à la clé de l'instance : un handle altéré est refusé. L'autorisation (IP, identité, droit) est de toute
// façon rejouée à CHAQUE appel : forger un handle ne donne jamais plus que ce que l'identité de l'appelant permet.
const MAC_LEN = 8;
const INLINE_MAX = 64 - 1 - 2 - MAC_LEN;
export const HANDLE_MAX = 64;

export function createHandles(secret, { max = 20_000 } = {}) {
  const key = createHash('sha256').update(`ologicos-nfs|${secret}`).digest();
  const mac = (name, rel) => createHmac('sha256', key).update(`${name}\0${rel}`).digest().subarray(0, MAC_LEN);
  const long = new Map(); // balise hex → chemin

  return {
    encode(idx, name, rel) {
      const m = mac(name, rel);
      const head = Buffer.alloc(3); head.writeUInt16BE(idx, 1);
      const path = Buffer.from(rel, 'utf8');
      if (path.length <= INLINE_MAX) { head[0] = 1; return Buffer.concat([head, m, path]); }
      head[0] = 2;
      const k = m.toString('hex');
      long.delete(k); long.set(k, rel);
      if (long.size > max) long.delete(long.keys().next().value);
      return Buffer.concat([head, m]);
    },
    /** @returns {{ idx: number, rel: string } | null} */
    decode(buf, names) {
      if (!Buffer.isBuffer(buf) || buf.length < 3 + MAC_LEN || buf.length > HANDLE_MAX) return null;
      const idx = buf.readUInt16BE(1);
      const name = names[idx];
      if (name === undefined) return null;
      const m = buf.subarray(3, 3 + MAC_LEN);
      let rel;
      if (buf[0] === 1) rel = buf.subarray(3 + MAC_LEN).toString('utf8');
      else if (buf[0] === 2 && buf.length === 3 + MAC_LEN) rel = long.get(m.toString('hex'));
      else return null;
      if (rel === undefined || !mac(name, rel).equals(m)) return null;
      return { idx, rel };
    },
  };
}

/** Identifiant de fichier (fileid3) stable : 63 bits du SHA-1 de `export\0chemin`. La racine d'un export a un identifiant propre. */
export function fileIdOf(name, rel) {
  return createHash('sha1').update(`${name}\0${rel}`).digest().readBigUInt64BE() & 0x7fffffffffffffffn;
}
