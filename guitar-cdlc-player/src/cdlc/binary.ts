const utf8 = new TextDecoder('utf-8');

export class BinaryReader {
  private readonly view: DataView;
  pos = 0;

  constructor(readonly bytes: Uint8Array, private readonly littleEndian = true) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get remaining(): number {
    return this.bytes.length - this.pos;
  }

  private need(n: number): void {
    if (this.pos + n > this.bytes.length) {
      throw new RangeError(`Unexpected end of data at ${this.pos} (+${n}, size ${this.bytes.length})`);
    }
  }

  skip(n: number): void {
    this.need(n);
    this.pos += n;
  }
  u8(): number {
    this.need(1);
    return this.view.getUint8(this.pos++);
  }
  i8(): number {
    this.need(1);
    return this.view.getInt8(this.pos++);
  }
  i16(): number {
    this.need(2);
    const v = this.view.getInt16(this.pos, this.littleEndian);
    this.pos += 2;
    return v;
  }
  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.pos, this.littleEndian);
    this.pos += 2;
    return v;
  }
  u24(): number {
    this.need(3);
    const b = this.bytes;
    const p = this.pos;
    this.pos += 3;
    return this.littleEndian ? b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) : (b[p] << 16) | (b[p + 1] << 8) | b[p + 2];
  }
  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.pos, this.littleEndian);
    this.pos += 4;
    return v;
  }
  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.pos, this.littleEndian);
    this.pos += 4;
    return v;
  }
  /** 40-bit unsigned (PSARC offsets/lengths). Safe within Number precision. */
  u40(): number {
    this.need(5);
    const b = this.bytes;
    const p = this.pos;
    this.pos += 5;
    if (this.littleEndian) return b[p] + b[p + 1] * 2 ** 8 + b[p + 2] * 2 ** 16 + b[p + 3] * 2 ** 24 + b[p + 4] * 2 ** 32;
    return b[p] * 2 ** 32 + b[p + 1] * 2 ** 24 + b[p + 2] * 2 ** 16 + b[p + 3] * 2 ** 8 + b[p + 4];
  }
  f32(): number {
    this.need(4);
    const v = this.view.getFloat32(this.pos, this.littleEndian);
    this.pos += 4;
    return v;
  }
  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.pos, this.littleEndian);
    this.pos += 8;
    return v;
  }
  bytesN(n: number): Uint8Array {
    this.need(n);
    const v = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }
  /** Fixed-size zero-terminated UTF-8 string field. */
  str(n: number): string {
    const raw = this.bytesN(n);
    const end = raw.indexOf(0);
    return utf8.decode(end >= 0 ? raw.subarray(0, end) : raw);
  }
  /** Reads an int32 count followed by that many items. */
  array<T>(read: (r: BinaryReader) => T, maxCount = 5_000_000): T[] {
    const count = this.i32();
    if (count < 0 || count > maxCount) throw new RangeError(`Invalid array count ${count} at ${this.pos - 4}`);
    const out = new Array<T>(count);
    for (let i = 0; i < count; i++) out[i] = read(this);
    return out;
  }
}
