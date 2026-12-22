import { utf16 } from './crypto.js';

/**
 * Service RPC « srvsvc » (MS-SRVS) sur le tube nommé `\PIPE\srvsvc` de IPC$ : juste ce qu'il faut pour que `\\hôte\` et `net view`
 * affichent la liste des partages (NetrShareEnum niveaux 0 et 1, NetrShareGetInfo niveaux 0 et 1). DCE/RPC orienté connexion, NDR 32 bits.
 */
const SRVSVC_UUID = Buffer.from('c84f324b7016d30112785a47bf6ee188', 'hex'); // 4B324FC8-1670-01D3-1278-5A47BF6EE188 (ordre RPC)
const NDR32_UUID = Buffer.from('045d888aeb1cc9119fe808002b104860', 'hex'); // 8A885D04-1CEB-11C9-9FE8-08002B104860
const PT = { REQUEST: 0, RESPONSE: 2, FAULT: 3, BIND: 11, BIND_ACK: 12, BIND_NAK: 13 };
const FAULT_OP_RANGE = 0x1c010002;
const FAULT_ACCESS_DENIED = 0x00000005;
const ERR = { OK: 0, ACCESS_DENIED: 5, NOT_SUPPORTED: 50, INVALID_LEVEL: 124, NET_NAME_NOT_FOUND: 2310 };
const pad4 = (n) => (4 - (n % 4)) % 4;
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };

/** Chaîne NDR conformante-variable (max, offset 0, longueur) terminée par NUL, alignée sur 4. */
function ndrString(s) {
  const t = utf16(`${s}\0`);
  const n = t.length / 2;
  return Buffer.concat([u32(n), u32(0), u32(n), t, Buffer.alloc(pad4(t.length))]);
}

function header(type, flags, callId, fragLen) {
  const h = Buffer.alloc(16);
  h[0] = 5; h[1] = 0; h[2] = type; h[3] = flags; h[4] = 0x10; // représentation de données : petit-boutiste, ASCII, IEEE
  h.writeUInt16LE(fragLen, 8); h.writeUInt16LE(0, 10); h.writeUInt32LE(callId, 12);
  return h;
}

const fault = (callId, ctxId, status) => {
  const body = Buffer.alloc(16); body.writeUInt16LE(ctxId, 4); body.writeUInt32LE(status >>> 0, 8);
  return Buffer.concat([header(PT.FAULT, 0x03, callId, 16 + body.length), body]);
};

/** Réponse (éventuellement fragmentée pour tenir dans `maxFrag`). */
function responses(callId, ctxId, stub, maxFrag) {
  const chunk = Math.max(64, maxFrag - 24);
  const out = [];
  for (let off = 0; off < stub.length || off === 0; off += chunk) {
    const part = stub.subarray(off, off + chunk);
    const first = off === 0; const last = off + chunk >= stub.length;
    const body = Buffer.alloc(8); body.writeUInt32LE(stub.length, 0); body.writeUInt16LE(ctxId, 4);
    out.push(Buffer.concat([header(PT.RESPONSE, (first ? 1 : 0) | (last ? 2 : 0), callId, 24 + part.length), body, part]));
    if (last) break;
  }
  return out;
}

function bind(pdu) {
  if (pdu.length < 28) return null;
  const callId = pdu.readUInt32LE(12);
  const maxXmit = pdu.readUInt16LE(16); const maxRecv = pdu.readUInt16LE(18);
  const assoc = pdu.readUInt32LE(20) || 0x1234;
  const n = pdu[24];
  const results = [];
  let off = 28;
  for (let i = 0; i < n; i++) {
    if (off + 24 > pdu.length) return null;
    const ctxId = pdu.readUInt16LE(off); const nt = pdu[off + 2];
    const abs = pdu.subarray(off + 4, off + 20);
    off += 24;
    let ndr = false;
    for (let j = 0; j < nt; j++) { if (off + 20 > pdu.length) return null; if (pdu.subarray(off, off + 16).equals(NDR32_UUID)) ndr = true; off += 20; }
    results.push({ ctxId, ok: abs.equals(SRVSVC_UUID) && ndr });
  }
  const addr = Buffer.from('\\PIPE\\srvsvc\0', 'latin1');
  const head = Buffer.alloc(8); head.writeUInt16LE(Math.min(maxXmit || 4280, 4280), 0); head.writeUInt16LE(Math.min(maxRecv || 4280, 4280), 2); head.writeUInt32LE(assoc, 4);
  const sec = Buffer.concat([u16(addr.length), addr]);
  const padSec = Buffer.alloc(pad4(2 + addr.length));
  const list = Buffer.alloc(4); list[0] = results.length;
  const items = Buffer.concat(results.map((r) => {
    const b = Buffer.alloc(24);
    b.writeUInt16LE(r.ok ? 0 : 2, 0); b.writeUInt16LE(r.ok ? 0 : 1, 2); // 0 = acceptée ; 2 = refus du fournisseur (syntaxe abstraite inconnue)
    if (r.ok) { NDR32_UUID.copy(b, 4); b.writeUInt32LE(2, 20); }
    return b;
  }));
  const body = Buffer.concat([head, sec, padSec, list, items]);
  return { pdu: Buffer.concat([header(PT.BIND_ACK, 0x03, callId, 16 + body.length), body]), maxRecv: Math.min(maxRecv || 4280, 4280), callId };
}
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };

/** Lit « [unique] chaîne » (référent + chaîne NDR) à `off` ; retourne { next, value }. */
function readUniqueString(b, off) {
  if (off + 4 > b.length) return null;
  const ref = b.readUInt32LE(off); off += 4;
  if (ref === 0) return { next: off, value: null };
  if (off + 12 > b.length) return null;
  const actual = b.readUInt32LE(off + 8); off += 12;
  const bytes = actual * 2;
  if (actual > 512 || off + bytes > b.length) return null;
  const value = b.subarray(off, off + bytes).toString('utf16le').replace(/\0+$/, '');
  return { next: off + bytes + pad4(bytes), value };
}

const infoLevel1 = (s) => ({ name: s.name, type: s.type ?? 0, comment: s.comment ?? '' });

function enumStub(stub, shares) {
  const sv = readUniqueString(stub, 0); if (!sv) return null;
  if (sv.next + 8 > stub.length) return null;
  const level = stub.readUInt32LE(sv.next);
  const hasResume = stub.length >= sv.next + 8 + 4 + 4 && stub.readUInt32LE(sv.next + 4) === level; // lecture tolérante : drapeau de pointeur de reprise ci-dessous
  void hasResume;
  if (level !== 0 && level !== 1) return { err: ERR.INVALID_LEVEL, level };
  // PreferedMaximumLength(4) puis pointeur ResumeHandle : on cherche à la fin de la pile (dernier DWORD = référent ou valeur).
  const tail = stub.length >= 8 ? stub.readUInt32LE(stub.length - 8) : 0;
  const resumeNonNull = stub.length >= 12 && tail !== 0 && stub.length - 8 >= sv.next + 16;
  const n = shares.length;
  const parts = [u32(level), u32(level), u32(0x00020000), u32(n), u32(n ? 0x00020004 : 0)];
  if (n) {
    parts.push(u32(n));
    let ref = 0x00020008;
    const strings = [];
    for (const s of shares) {
      const info = infoLevel1(s);
      if (level === 0) { parts.push(u32(ref)); ref += 4; strings.push(ndrString(info.name)); } else { parts.push(u32(ref), u32(info.type), u32(ref + 4)); ref += 8; strings.push(ndrString(info.name), ndrString(info.comment)); }
    }
    parts.push(...strings);
  }
  parts.push(u32(n)); // TotalEntries
  if (resumeNonNull) parts.push(u32(0x00020100), u32(0)); else parts.push(u32(0));
  parts.push(u32(ERR.OK));
  return { stub: Buffer.concat(parts) };
}

function getInfoStub(stub, shares) {
  const sv = readUniqueString(stub, 0); if (!sv) return null;
  // NetName : chaîne NDR (sans référent) puis niveau
  let off = sv.next;
  if (off + 12 > stub.length) return null;
  const actual = stub.readUInt32LE(off + 8); off += 12;
  if (actual > 512 || off + actual * 2 > stub.length) return null;
  const name = stub.subarray(off, off + actual * 2).toString('utf16le').replace(/\0+$/, '');
  off += actual * 2 + pad4(actual * 2);
  if (off + 4 > stub.length) return null;
  const level = stub.readUInt32LE(off);
  if (level !== 0 && level !== 1) return { stub: Buffer.concat([u32(0), u32(ERR.INVALID_LEVEL)]) };
  const s = shares.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!s) return { stub: Buffer.concat([u32(0), u32(ERR.NET_NAME_NOT_FOUND)]) };
  const info = infoLevel1(s);
  const body = level === 0 ? [u32(level), u32(0x00020000), u32(0x00020004), ndrString(info.name)]
    : [u32(level), u32(0x00020000), u32(0x00020004), u32(info.type), u32(0x00020008), ndrString(info.name), ndrString(info.comment)];
  return { stub: Buffer.concat([...body, u32(ERR.OK)]) };
}

/**
 * Traite une PDU reçue sur le tube. `state` = { bound, maxRecv } (conservé par ouverture du tube) ; `shares` = [{ name, comment }].
 * Retourne la liste des PDU de réponse (vide si la PDU est ignorée).
 */
export function handleRpc(pdu, state, shares) {
  if (pdu.length < 16 || pdu[0] !== 5) return [];
  const type = pdu[2]; const callId = pdu.readUInt32LE(12);
  if (type === PT.BIND) {
    const r = bind(pdu);
    if (!r) return [];
    state.bound = true; state.maxRecv = r.maxRecv;
    return [r.pdu];
  }
  if (type !== PT.REQUEST) return [];
  if (pdu.length < 24) return [];
  const ctxId = pdu.readUInt16LE(20); const opnum = pdu.readUInt16LE(22);
  if (!state.bound) return [fault(callId, ctxId, FAULT_ACCESS_DENIED)];
  let off = 24;
  if (pdu[3] & 0x80) off += 16; // objet UUID présent
  const stub = pdu.subarray(off);
  let out = null;
  try {
    if (opnum === 15 || opnum === 36) out = enumStub(stub, shares); // NetrShareEnum / NetrShareEnumSticky
    else if (opnum === 16) out = getInfoStub(stub, shares); // NetrShareGetInfo
    else return [fault(callId, ctxId, FAULT_OP_RANGE)];
  } catch { out = null; }
  if (!out) return [fault(callId, ctxId, FAULT_OP_RANGE)];
  if (out.err) return responses(callId, ctxId, Buffer.concat([u32(out.level ?? 0), u32(0), u32(0), u32(0), u32(0), u32(out.err)]), state.maxRecv ?? 4280);
  return responses(callId, ctxId, out.stub, state.maxRecv ?? 4280);
}

export { SRVSVC_UUID, NDR32_UUID };
