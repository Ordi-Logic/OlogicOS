/** Calculs de sous-réseaux IPv4 / IPv6 en BigInt. Les erreurs portent une clé i18n (`errors.<clé>`). */
export interface SubnetInfo {
  version: 4 | 6; prefix: number;
  address: string; network: string; cidr: string; first: string; last: string;
  netmask: string; wildcard: string; broadcast: string | null;
  total: string; hosts: string;
}

export class ToolError extends Error {
  constructor(public key: string, public detail = '') { super(key); }
}

export function parseV4(s: string): bigint | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const p of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(p) || Number(p) > 255) return null;
    n = (n << 8n) | BigInt(p);
  }
  return n;
}

export const formatV4 = (n: bigint): string => [24n, 16n, 8n, 0n].map((b) => String((n >> b) & 255n)).join('.');

export function parseV6(input: string): bigint | null {
  let s = input.toLowerCase();
  const v4 = /(^|:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const n = parseV4(v4[2]);
    if (n === null) return null;
    s = s.slice(0, s.length - v4[2].length) + `${(n >> 16n).toString(16)}:${(n & 0xffffn).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  let n = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    n = (n << 16n) | BigInt(`0x${g}`);
  }
  return n;
}

/** Forme canonique RFC 5952 : plus longue suite de zéros (≥ 2 groupes) compressée en `::`. */
export function formatV6(n: bigint): string {
  const g = Array.from({ length: 8 }, (_, i) => ((n >> BigInt(112 - 16 * i)) & 0xffffn).toString(16));
  let best = -1, len = 0;
  for (let i = 0; i < 8;) {
    let j = i;
    while (j < 8 && g[j] === '0') j++;
    if (j - i > len && j - i >= 2) { best = i; len = j - i; }
    i = j + 1;
  }
  return best < 0 ? g.join(':') : `${g.slice(0, best).join(':')}::${g.slice(best + len).join(':')}`;
}

function prefixFromMask(mask: bigint): number | null {
  for (let p = 0; p <= 32; p++) if (mask === (((1n << 32n) - 1n) ^ ((1n << BigInt(32 - p)) - 1n))) return p;
  return null;
}

export function subnet(input: string): SubnetInfo {
  const [addrText, suffix, extra] = input.trim().split(/\s*\/\s*|\s+/);
  if (!addrText || extra !== undefined) throw new ToolError('invalidAddress');
  const version = addrText.includes(':') ? 6 : 4;
  const addr = version === 6 ? parseV6(addrText) : parseV4(addrText);
  if (addr === null) throw new ToolError('invalidAddress');
  const bits = version === 6 ? 128 : 32;
  let prefix: number | null = bits;
  if (suffix !== undefined) {
    if (/^\d{1,3}$/.test(suffix)) prefix = Number(suffix);
    else { const m = version === 4 ? parseV4(suffix) : null; prefix = m === null ? null : prefixFromMask(m); }
  }
  if (prefix === null || prefix > bits) throw new ToolError('invalidPrefix');
  const all = (1n << BigInt(bits)) - 1n;
  const host = (1n << BigInt(bits - prefix)) - 1n;
  const net = addr & (all ^ host);
  const top = net | host;
  const fmt = version === 6 ? formatV6 : formatV4;
  const reserved = version === 4 && prefix < 31; // RFC 3021 : /31 sans réseau ni broadcast
  const total = host + 1n;
  return {
    version, prefix, address: fmt(addr), network: fmt(net), cidr: `${fmt(net)}/${prefix}`,
    first: fmt(reserved ? net + 1n : net), last: fmt(reserved ? top - 1n : top),
    netmask: fmt(all ^ host), wildcard: fmt(host), broadcast: version === 4 && prefix < 31 ? fmt(top) : null,
    total: total.toString(), hosts: (reserved ? total - 2n : total).toString(),
  };
}

export interface VlsmRow { requested: number; capacity: number; cidr: string; netmask: string; first: string; last: string; broadcast: string }

/** Découpage VLSM : besoins en hôtes servis du plus grand au plus petit, blocs contigus. */
export function vlsm(base: string, requests: number[]): VlsmRow[] {
  const parent = subnet(base);
  if (parent.version !== 4) throw new ToolError('vlsmIpv4Only');
  if (!requests.length || requests.some((r) => !Number.isSafeInteger(r) || r < 1)) throw new ToolError('invalidHostList');
  let cursor = parseV4(parent.network)!;
  const end = cursor + BigInt(parent.total);
  return [...requests].sort((a, b) => b - a).map((requested) => {
    let hostBits = 2;
    while (2 ** hostBits - 2 < requested) hostBits++;
    const size = 1n << BigInt(hostBits);
    if (hostBits > 32 - parent.prefix || cursor + size > end) throw new ToolError('vlsmNoSpace');
    const s = subnet(`${formatV4(cursor)}/${32 - hostBits}`);
    cursor += size;
    return { requested, capacity: Number(s.hosts), cidr: s.cidr, netmask: s.netmask, first: s.first, last: s.last, broadcast: s.broadcast! };
  });
}
