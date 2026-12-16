// MS-PSRP (PowerShell Remoting Protocol) minimal : fragments, messages et CLIXML, sans E/S.
// Seules des commandes structurées sont envoyées (IsScript = false) : aucune valeur n'est interprétée comme du code,
// et les points de terminaison JEA (NoLanguage) les acceptent.
import { randomUUID } from 'node:crypto';
import { ConnectorError } from '../errors.js';

export const MSG = {
  SESSION_CAPABILITY: 0x00010002, INIT_RUNSPACEPOOL: 0x00010004, RUNSPACEPOOL_STATE: 0x00021005, CREATE_PIPELINE: 0x00021006,
  APPLICATION_PRIVATE_DATA: 0x00021009, PIPELINE_OUTPUT: 0x00041004, ERROR_RECORD: 0x00041005, PIPELINE_STATE: 0x00041006,
};
export const POOL_STATE = { OPENED: 2, CLOSED: 3, BROKEN: 5 };
export const PIPELINE_STATE = { STOPPED: 3, COMPLETED: 4, FAILED: 5 };
export const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const TO_SERVER = 2;

// System.Guid.ToByteArray() : les trois premiers groupes sont en little-endian.
const swapGuid = (b) => { b.subarray(0, 4).reverse(); b.subarray(4, 6).reverse(); b.subarray(6, 8).reverse(); return b; };
export const guidToBytes = (g) => swapGuid(Buffer.from(g.replaceAll('-', ''), 'hex'));
export const bytesToGuid = (b) => {
  const h = swapGuid(Buffer.from(b)).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

export function encodeMessage(type, rpid, pid, xml, destination = TO_SERVER) {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(destination, 0); head.writeUInt32LE(type, 4);
  return Buffer.concat([head, guidToBytes(rpid), guidToBytes(pid), Buffer.from(xml, 'utf8')]);
}

export function decodeMessage(buf) {
  if (buf.length < 40) throw new ConnectorError('PROTOCOL', 'message PSRP tronqué');
  let data = buf.subarray(40);
  if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) data = data.subarray(3);
  return { type: buf.readUInt32LE(4), rpid: bytesToGuid(buf.subarray(8, 24)), pid: bytesToGuid(buf.subarray(24, 40)), xml: data.toString('utf8') };
}

/** Découpe un message en fragments d'au plus `maxBlob` octets utiles. */
export function fragment(message, objectId, maxBlob = 32 * 1024) {
  const out = [];
  for (let off = 0, id = 0; off < message.length || id === 0; off += maxBlob, id++) {
    const blob = message.subarray(off, off + maxBlob);
    const h = Buffer.alloc(21);
    h.writeBigUInt64BE(BigInt(objectId), 0); h.writeBigUInt64BE(BigInt(id), 8);
    h[16] = (id === 0 ? 1 : 0) | (off + maxBlob >= message.length ? 2 : 0);
    h.writeUInt32BE(blob.length, 17);
    out.push(Buffer.concat([h, blob]));
  }
  return out;
}

/** Réassemble un flux de fragments ; `push(bytes)` retourne les messages complets décodés. */
export function createDefragmenter({ maxBytes = 8 * 1024 * 1024 } = {}) {
  let pending = Buffer.alloc(0);
  const objects = new Map();
  let buffered = 0;
  return {
    push(bytes) {
      pending = Buffer.concat([pending, bytes]);
      const done = [];
      while (pending.length >= 21) {
        const len = pending.readUInt32BE(17);
        if (len > maxBytes) throw new ConnectorError('TOO_LARGE', 'fragment PSRP trop grand');
        if (pending.length < 21 + len) break;
        const id = pending.readBigUInt64BE(0); const flags = pending[16];
        const parts = (flags & 1) ? [] : objects.get(id);
        if (!parts) throw new ConnectorError('PROTOCOL', 'fragment PSRP hors séquence');
        parts.push(pending.subarray(21, 21 + len));
        buffered += len;
        if (buffered > maxBytes) throw new ConnectorError('TOO_LARGE', `réponse PSRP > ${maxBytes} octets`);
        if (flags & 2) { objects.delete(id); done.push(decodeMessage(Buffer.concat(parts))); } else objects.set(id, parts);
        pending = pending.subarray(21 + len);
      }
      return done;
    },
  };
}

// ── CLIXML ──────────────────────────────────────────────────────────────────────────────────
const XML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
export function escapeString(s) {
  return String(s)
    .replace(/_(?=[xX])/g, '_x005F_')
    .replace(/[\u0000-\u001f\u007f-\u009f\ud800-\udfff\ufffe\uffff]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`)
    .replace(/[&<>"']/g, (c) => XML_ESC[c]);
}
export function unescapeString(s) {
  return s
    .replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e] ?? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))))
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

const HOST_INFO = '<MS><B N="_isHostNull">true</B><B N="_isHostUINull">true</B><B N="_isHostRawUINull">true</B><B N="_useRunspaceHost">true</B></MS>';

export function sessionCapabilityXml() {
  return '<Obj RefId="0"><MS><Version N="protocolversion">2.3</Version><Version N="PSVersion">2.0</Version><Version N="SerializationVersion">1.1.0.1</Version></MS></Obj>';
}

function writer() {
  let ref = 0; let tn = 0;
  const enumObj = (name, type, text, value) => `<Obj N="${name}" RefId="${ref++}"><TN RefId="${tn++}"><T>${type}</T><T>System.Enum</T><T>System.ValueType</T><T>System.Object</T></TN><ToString>${text}</ToString><I32>${value}</I32></Obj>`;
  const list = (name, items, types) => `<Obj${name ? ` N="${name}"` : ''} RefId="${ref++}"><TN RefId="${tn++}">${types.map((t) => `<T>${t}</T>`).join('')}</TN><LST>${items}</LST></Obj>`;
  return { enumObj, list, ref: () => ref++ };
}

export function initRunspacePoolXml() {
  const w = writer();
  const root = w.ref();
  return `<Obj RefId="${root}"><MS><I32 N="MinRunspaces">1</I32><I32 N="MaxRunspaces">1</I32>`
    + w.enumObj('PSThreadOptions', 'System.Management.Automation.Runspaces.PSThreadOptions', 'Default', 0)
    + w.enumObj('ApartmentState', 'System.Threading.ApartmentState', 'Unknown', 2)
    + `<Obj N="HostInfo" RefId="${w.ref()}">${HOST_INFO}</Obj><Nil N="ApplicationArguments" /></MS></Obj>`;
}

const LIST_TYPES = ['System.Collections.Generic.List`1[[System.Management.Automation.PSObject, System.Management.Automation, Version=1.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35]]', 'System.Object'];
const MERGES = ['MergeMyResult', 'MergeToResult', 'MergePreviousResults', 'MergeError', 'MergeWarning', 'MergeVerbose', 'MergeDebug', 'MergeInformation'];

function valueXml(w, v) {
  if (typeof v === 'boolean') return `<B N="V">${v}</B>`;
  if (Number.isSafeInteger(v)) return Math.abs(v) < 2 ** 31 ? `<I32 N="V">${v}</I32>` : `<I64 N="V">${v}</I64>`;
  if (typeof v === 'string') return `<S N="V">${escapeString(v)}</S>`;
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return w.list('V', v.map((x) => `<S>${escapeString(x)}</S>`).join(''), ['System.Object[]', 'System.Array', 'System.Object']);
  throw new ConnectorError('INVALID_TARGET', 'valeur de paramètre PowerShell non supportée');
}

/** `commands` : [{ name, params?: { Nom: string | number | boolean | string[] } }], chaînées par `|`. */
export function createPipelineXml(commands) {
  if (!Array.isArray(commands) || !commands.length) throw new ConnectorError('INVALID_TARGET', 'pipeline vide');
  const w = writer();
  const root = w.ref();
  const head = w.enumObj('ApartmentState', 'System.Threading.ApartmentState', 'Unknown', 2)
    + w.enumObj('RemoteStreamOptions', 'System.Management.Automation.RemoteStreamOptions', '0', 0);
  const cmds = commands.map((c) => {
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(c.name)) throw new ConnectorError('INVALID_TARGET', 'nom de commande invalide');
    const args = Object.entries(c.params ?? {}).map(([k, v]) => {
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(k)) throw new ConnectorError('INVALID_TARGET', 'nom de paramètre invalide');
      return `<Obj RefId="${w.ref()}"><MS><S N="N">${k}</S>${valueXml(w, v)}</MS></Obj>`;
    }).join('');
    const merges = MERGES.map((m) => w.enumObj(m, 'System.Management.Automation.Runspaces.PipelineResultTypes', 'None', 0)).join('');
    return `<Obj RefId="${w.ref()}"><MS><S N="Cmd">${c.name}</S><B N="IsScript">false</B><Nil N="UseLocalScope" />${merges}${w.list('Args', args, LIST_TYPES)}</MS></Obj>`;
  }).join('');
  return `<Obj RefId="${root}"><MS><B N="NoInput">true</B>${head}<B N="AddToHistory">false</B><Obj N="HostInfo" RefId="${w.ref()}">${HOST_INFO}</Obj>`
    + `<Obj N="PowerShell" RefId="${w.ref()}"><MS><B N="IsNested">false</B><Nil N="ExtraCmds" />${w.list('Cmds', cmds, LIST_TYPES)}<Nil N="History" /><B N="RedirectShellErrorOutputPipe">true</B></MS></Obj>`
    + '<B N="IsNested">false</B></MS></Obj>';
}

const intField = (xml, name) => { const m = new RegExp(`<I32 N="${name}">(-?\\d+)</I32>`).exec(xml); return m ? Number(m[1]) : null; };
export const poolStateOf = (xml) => intField(xml, 'RunspaceState');
export const pipelineStateOf = (xml) => intField(xml, 'PipelineState');

/** Objet de sortie → texte. Les pipelines de collecte se terminent par ConvertTo-Json : la sortie est une chaîne. */
export function outputText(xml) {
  const direct = /^\s*<S(?:\s[^>]*)?>([\s\S]*)<\/S>\s*$/.exec(xml);
  if (direct) return unescapeString(direct[1]);
  if (/^\s*<S\s*\/>\s*$/.test(xml)) return '';
  const wrapped = /<ToString>([\s\S]*?)<\/ToString>/.exec(xml) ?? /<S>([\s\S]*?)<\/S>/.exec(xml);
  return wrapped ? unescapeString(wrapped[1]) : '';
}

/** Identifiant d'erreur PowerShell (ex. `PathNotFound,Microsoft…`), jamais le message : il peut contenir des données de l'hôte. */
export function errorId(xml) {
  const m = /<S N="FullyQualifiedErrorId">([\s\S]*?)<\/S>/.exec(xml);
  return m ? unescapeString(m[1]).replace(/[^\w.,:-]/g, '').slice(0, 200) || 'Error' : 'Error';
}

export const newId = () => randomUUID().toUpperCase();
