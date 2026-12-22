// XDR (RFC 4506) limité à NFSv3. Codec propre au module (aucun import du cœur). Lecture bornée : les octets viennent du réseau.
export class XdrError extends Error { constructor() { super('XDR'); this.name = 'XdrError'; this.code = 'XDR'; } }

const pad = (n) => (4 - (n % 4)) % 4;

export class Writer {
  #parts = [];
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); this.#parts.push(b); return this; }
  u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(v)); this.#parts.push(b); return this; }
  bool(v) { return this.u32(v ? 1 : 0); }
  fixed(b) { this.#parts.push(b, Buffer.alloc(pad(b.length))); return this; }
  opaque(b) { return this.u32(b.length).fixed(b); }
  str(s) { return this.opaque(Buffer.from(s, 'utf8')); }
  raw(b) { this.#parts.push(b); return this; }
  build() { return Buffer.concat(this.#parts); }
}

export class Reader {
  #b; #o = 0;
  constructor(b) { this.#b = b; }
  #take(n) {
    if (!Number.isInteger(n) || n < 0 || this.#o + n > this.#b.length) throw new XdrError();
    const out = this.#b.subarray(this.#o, this.#o + n);
    this.#o += n;
    return out;
  }
  u32() { return this.#take(4).readUInt32BE(); }
  u64() { return this.#take(8).readBigUInt64BE(); }
  bool() { return this.u32() !== 0; }
  fixed(n) { const out = this.#take(n); this.#take(pad(n)); return out; }
  /** `max` borne la taille annoncée par le client avant toute allocation. */
  opaque(max = 1 << 20) { const n = this.u32(); if (n > max) throw new XdrError(); return this.fixed(n); }
  str(max = 4096) { return this.opaque(max).toString('utf8'); }
  get left() { return this.#b.length - this.#o; }
}
