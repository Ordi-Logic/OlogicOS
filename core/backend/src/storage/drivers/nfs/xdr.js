// XDR (RFC 4506), limité à ce dont NFSv3 a besoin. La lecture est bornée : les octets viennent du réseau.
import { StorageError } from '../../errors.js';

const pad = (n) => (4 - (n % 4)) % 4;

export class Writer {
  #parts = [];
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); this.#parts.push(b); return this; }
  u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(v)); this.#parts.push(b); return this; }
  bool(v) { return this.u32(v ? 1 : 0); }
  fixed(b) { this.#parts.push(b, Buffer.alloc(pad(b.length))); return this; }
  opaque(b) { return this.u32(b.length).fixed(b); }
  str(s) { return this.opaque(Buffer.from(s, 'utf8')); }
  build() { return Buffer.concat(this.#parts); }
}

export class Reader {
  #b; #o = 0;
  constructor(b) { this.#b = b; }
  #take(n) {
    if (n < 0 || this.#o + n > this.#b.length) throw new StorageError('FAILED');
    const out = this.#b.subarray(this.#o, this.#o + n);
    this.#o += n;
    return out;
  }
  u32() { return this.#take(4).readUInt32BE(); }
  u64() { return this.#take(8).readBigUInt64BE(); }
  bool() { return this.u32() !== 0; }
  fixed(n) { const out = this.#take(n); this.#take(pad(n)); return out; }
  opaque() { return this.fixed(this.u32()); }
  str() { return this.opaque().toString('utf8'); }
  rest() { return this.#b.subarray(this.#o); }
}
