import { getAddressDecoder, getAddressEncoder, type Address } from "@solana/kit";

const addrEnc = getAddressEncoder();
const addrDec = getAddressDecoder();

export class Writer {
  private buf: number[] = [];
  bytes(b: ArrayLike<number>): this {
    for (let i = 0; i < b.length; i++) this.buf.push(b[i] & 0xff);
    return this;
  }
  u8(v: number): this {
    this.buf.push(v & 0xff);
    return this;
  }
  bool(v: boolean): this {
    return this.u8(v ? 1 : 0);
  }
  u16(v: number): this {
    return this.u8(v).u8(v >> 8);
  }
  u32(v: number): this {
    for (let i = 0; i < 4; i++) this.buf.push((v >>> (8 * i)) & 0xff);
    return this;
  }
  u64(v: bigint | number): this {
    let x = BigInt.asUintN(64, BigInt(v));
    for (let i = 0; i < 8; i++) {
      this.buf.push(Number(x & 0xffn));
      x >>= 8n;
    }
    return this;
  }
  i32(v: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, v, true);
    return this.bytes(b);
  }
  i64(v: bigint | number): this {
    return this.u64(BigInt.asUintN(64, BigInt(v)));
  }
  address(a: Address): this {
    return this.bytes(addrEnc.encode(a));
  }
  vecU64(vs: bigint[]): this {
    this.u32(vs.length);
    for (const v of vs) this.u64(v);
    return this;
  }
  done(): Uint8Array {
    return Uint8Array.from(this.buf);
  }
}

export class Reader {
  private view: DataView;
  constructor(
    private data: Uint8Array,
    public offset = 0,
  ) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  at(offset: number): this {
    this.offset = offset;
    return this;
  }
  u8(): number {
    return this.data[this.offset++];
  }
  bool(): boolean {
    return this.u8() !== 0;
  }
  u16(): number {
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }
  u32(): number {
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }
  u64(): bigint {
    const v = this.view.getBigUint64(this.offset, true);
    this.offset += 8;
    return v;
  }
  i32(): number {
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }
  i64(): bigint {
    const v = this.view.getBigInt64(this.offset, true);
    this.offset += 8;
    return v;
  }
  address(): Address {
    const a = addrDec.decode(this.data.subarray(this.offset, this.offset + 32));
    this.offset += 32;
    return a;
  }
  bytes(n: number): Uint8Array {
    const b = this.data.slice(this.offset, this.offset + n);
    this.offset += n;
    return b;
  }
  option<T>(f: () => T): T | null {
    return this.bool() ? f() : null;
  }
}

export function eq(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function tickerBytes(t: string): Uint8Array {
  const out = new Uint8Array(48);
  out.set(new TextEncoder().encode(t).subarray(0, 48));
  return out;
}

export function tickerString(b: Uint8Array): string {
  const end = b.indexOf(0);
  return new TextDecoder().decode(end === -1 ? b : b.subarray(0, end));
}
