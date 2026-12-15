// Codec IPP (RFC 8010) minimal : encodage de requêtes et décodage de réponses, sans dépendance.
// Seuls les types utiles à la supervision/impression sont encodables ; le décodeur lit tous les types et
// aplatit/ignore proprement les collections (begCollection…endCollection) pour ne jamais se désynchroniser.

export const OP = Object.freeze({ PRINT_JOB: 0x0002, GET_JOB_ATTRIBUTES: 0x0009, GET_PRINTER_ATTRIBUTES: 0x000b });
export const TAG = Object.freeze({
  OPERATION: 0x01, JOB: 0x02, END: 0x03, PRINTER: 0x04, UNSUPPORTED: 0x05,
  INTEGER: 0x21, BOOLEAN: 0x22, ENUM: 0x23, OCTET: 0x30, DATETIME: 0x31, RESOLUTION: 0x32, RANGE: 0x33, BEG_COLLECTION: 0x34,
  TEXT: 0x41, NAME: 0x42, KEYWORD: 0x44, URI: 0x45, URI_SCHEME: 0x46, CHARSET: 0x47, LANGUAGE: 0x48, MIME: 0x49, MEMBER_NAME: 0x4a, END_COLLECTION: 0x37,
});
const STRING_TAGS = new Set([TAG.TEXT, TAG.NAME, TAG.KEYWORD, TAG.URI, TAG.URI_SCHEME, TAG.CHARSET, TAG.LANGUAGE, TAG.MIME]);

/** Valeur typée : `str(TAG.KEYWORD, 'one-sided')`, `int(2)`, `bool(true)`, `enum(3)`. */
export const str = (tag, value) => ({ tag, value: String(value) });
export const int = (value) => ({ tag: TAG.INTEGER, value: Math.trunc(Number(value)) });
export const bool = (value) => ({ tag: TAG.BOOLEAN, value: !!value });
export const enumv = (value) => ({ tag: TAG.ENUM, value: Math.trunc(Number(value)) });

function encodeValue(v) {
  if (v.tag === TAG.INTEGER || v.tag === TAG.ENUM) { const b = Buffer.alloc(4); b.writeInt32BE(v.value); return b; }
  if (v.tag === TAG.BOOLEAN) return Buffer.from([v.value ? 1 : 0]);
  if (STRING_TAGS.has(v.tag)) return Buffer.from(String(v.value), 'utf8');
  throw new Error('ipp: type non encodable');
}

/**
 * groups : [{ tag: TAG.OPERATION|TAG.JOB, attrs: [[name, value | value[]]] }] ; `data` : document optionnel (Print-Job).
 * → Buffer
 */
export function encodeRequest({ version = [1, 1], operationId, requestId = 1, groups = [], data = null }) {
  const out = [];
  const head = Buffer.alloc(8); head[0] = version[0]; head[1] = version[1]; head.writeUInt16BE(operationId, 2); head.writeUInt32BE(requestId, 4);
  out.push(head);
  for (const g of groups) {
    out.push(Buffer.from([g.tag]));
    for (const [name, raw] of g.attrs) {
      const values = Array.isArray(raw) ? raw : [raw];
      values.forEach((v, i) => {
        const n = i === 0 ? Buffer.from(name, 'utf8') : Buffer.alloc(0);
        const val = encodeValue(v);
        if (n.length > 0xffff || val.length > 0xffff) throw new Error('ipp: valeur trop longue');
        const h = Buffer.alloc(3 + 2); h[0] = v.tag; h.writeUInt16BE(n.length, 1);
        const l = Buffer.alloc(2); l.writeUInt16BE(val.length);
        out.push(h.subarray(0, 3), n, l, val);
      });
    }
  }
  out.push(Buffer.from([TAG.END]));
  if (data?.length) out.push(data);
  return Buffer.concat(out);
}

const MAX_ATTRS = 2000;
function decodeValue(tag, buf) {
  if (tag === TAG.INTEGER || tag === TAG.ENUM) return buf.length === 4 ? buf.readInt32BE(0) : null;
  if (tag === TAG.BOOLEAN) return buf[0] === 1;
  if (STRING_TAGS.has(tag)) return buf.toString('utf8');
  if (tag === TAG.RANGE && buf.length === 8) return [buf.readInt32BE(0), buf.readInt32BE(4)];
  if (tag === TAG.OCTET) return buf.toString('hex');
  return null;
}

/**
 * Décode une réponse IPP. → { version, status (code), requestId, groups: [{ tag, attrs: { name: value | value[] } }] }
 * Lève `Error('ipp_malformed')` si la trame est tronquée ou incohérente (jamais d'accès hors borne).
 */
export function decodeResponse(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 9) throw new Error('ipp_malformed');
  const r = { version: `${buf[0]}.${buf[1]}`, status: buf.readUInt16BE(2), requestId: buf.readUInt32BE(4), groups: [] };
  let p = 8; let group = null; let last = null; let count = 0;
  const need = (n) => { if (p + n > buf.length) throw new Error('ipp_malformed'); };
  // Collection : lit jusqu'à endCollection (la valeur d'une collection est un objet { membre: valeur }).
  const readCollection = (depth) => {
    if (depth > 5) throw new Error('ipp_malformed');
    const obj = {}; let member = null;
    for (;;) {
      need(1); const tag = buf[p++];
      need(2); const nl = buf.readUInt16BE(p); p += 2; need(nl); p += nl;
      need(2); const vl = buf.readUInt16BE(p); p += 2; need(vl);
      const val = buf.subarray(p, p + vl); p += vl;
      if (tag === TAG.END_COLLECTION) return obj;
      if (tag === TAG.MEMBER_NAME) { member = val.toString('utf8'); continue; }
      const v = tag === TAG.BEG_COLLECTION ? readCollection(depth + 1) : decodeValue(tag, val);
      if (member !== null) { obj[member] = obj[member] === undefined ? v : [].concat(obj[member], v); }
    }
  };
  for (;;) {
    need(1); const tag = buf[p++];
    if (tag === TAG.END) break;
    if (tag <= 0x0f) { group = { tag, attrs: {} }; r.groups.push(group); last = null; continue; }
    if (!group) throw new Error('ipp_malformed');
    need(2); const nl = buf.readUInt16BE(p); p += 2; need(nl);
    const name = buf.subarray(p, p + nl).toString('utf8'); p += nl;
    need(2); const vl = buf.readUInt16BE(p); p += 2; need(vl);
    const val = buf.subarray(p, p + vl); p += vl;
    if (++count > MAX_ATTRS) throw new Error('ipp_malformed');
    const v = tag === TAG.BEG_COLLECTION ? readCollection(0) : decodeValue(tag, val);
    const key = nl ? name : last;
    if (!key) throw new Error('ipp_malformed');
    last = key;
    if (group.attrs[key] === undefined) group.attrs[key] = v;
    else group.attrs[key] = [].concat(group.attrs[key], v);
  }
  return r;
}

/** Statut IPP successful-ok (0x0000) à successful-ok-conflicting-attributes (0x0002) = succès. */
export const isSuccess = (status) => status >= 0x0000 && status <= 0x00ff;
/** Fusionne les attributs de toutes les groupes d'un tag donné (premier groupe prioritaire). */
export const attrsOf = (resp, tag) => Object.assign({}, ...resp.groups.filter((g) => g.tag === tag).map((g) => g.attrs).reverse());
