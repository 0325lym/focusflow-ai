'use strict';
/**
 * 瀏覽器用的精簡 Buffer：只實作後端實際用到的方法（Uint8Array 子類別）。
 * 支援編碼：utf8 / hex / base64 / base64url / ascii / latin1 / binary
 */
const enc = new TextEncoder();
const dec = new TextDecoder();

function normEnc(e) {
  const x = String(e || 'utf8').toLowerCase();
  if (x === 'utf-8') return 'utf8';
  if (x === 'binary') return 'latin1';
  return x;
}

function b64encode(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function b64decode(str) {
  let s = String(str).replace(/[\s]/g, '').replace(/-/g, '+').replace(/_/g, '/');
  s = s.replace(/[^A-Za-z0-9+/=]/g, '');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

class Buffer extends Uint8Array {
  static from(value, encodingOrOffset, length) {
    if (typeof value === 'string') return Buffer._fromString(value, encodingOrOffset);
    if (value instanceof ArrayBuffer) return new Buffer(value, encodingOrOffset || 0, length ?? (value.byteLength - (encodingOrOffset || 0)));
    if (ArrayBuffer.isView(value)) {
      const b = new Buffer(value.byteLength);
      b.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      return b;
    }
    if (Array.isArray(value)) { const b = new Buffer(value.length); b.set(value.map((n) => n & 0xff)); return b; }
    if (value && value.type === 'Buffer' && Array.isArray(value.data)) return Buffer.from(value.data);
    throw new TypeError('Buffer.from: unsupported value');
  }

  static _fromString(str, encoding) {
    const e = normEnc(encoding);
    if (e === 'utf8') return Buffer.from(enc.encode(str));
    if (e === 'hex') {
      const clean = str.length % 2 ? str.slice(0, -1) : str;
      const b = new Buffer(clean.length / 2);
      for (let i = 0; i < b.length; i += 1) b[i] = parseInt(clean.substr(i * 2, 2), 16);
      return b;
    }
    if (e === 'base64' || e === 'base64url') return Buffer.from(b64decode(str));
    if (e === 'ascii' || e === 'latin1') {
      const b = new Buffer(str.length);
      for (let i = 0; i < str.length; i += 1) b[i] = str.charCodeAt(i) & 0xff;
      return b;
    }
    throw new TypeError(`Unknown encoding: ${encoding}`);
  }

  static alloc(size, fill = 0) {
    const b = new Buffer(size);
    if (fill) b.fill(typeof fill === 'string' ? fill.charCodeAt(0) : fill);
    return b;
  }

  static allocUnsafe(size) { return new Buffer(size); }

  static isBuffer(v) { return v instanceof Buffer; }

  static byteLength(v, encoding) {
    if (typeof v === 'string') return Buffer._fromString(v, encoding).length;
    return v.byteLength;
  }

  static concat(list, total) {
    const len = total ?? list.reduce((n, b) => n + b.length, 0);
    const out = Buffer.alloc(len);
    let off = 0;
    for (const b of list) { out.set(b.subarray(0, Math.min(b.length, len - off)), off); off += b.length; if (off >= len) break; }
    return out;
  }

  toString(encoding, start = 0, end = this.length) {
    const bytes = this.subarray(start, end);
    const e = normEnc(encoding);
    if (e === 'utf8') return dec.decode(bytes);
    if (e === 'hex') { let s = ''; for (const x of bytes) s += x.toString(16).padStart(2, '0'); return s; }
    if (e === 'base64') return b64encode(bytes);
    if (e === 'base64url') return b64encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (e === 'ascii') { let s = ''; for (const x of bytes) s += String.fromCharCode(x & 0x7f); return s; }
    if (e === 'latin1') { let s = ''; for (const x of bytes) s += String.fromCharCode(x); return s; }
    throw new TypeError(`Unknown encoding: ${encoding}`);
  }

  toJSON() { return { type: 'Buffer', data: Array.from(this) }; }

  equals(other) {
    if (!other || other.length !== this.length) return false;
    for (let i = 0; i < this.length; i += 1) if (this[i] !== other[i]) return false;
    return true;
  }

  slice(start, end) { return this.subarray(start, end); }

  copy(target, targetStart = 0, sourceStart = 0, sourceEnd = this.length) {
    const part = this.subarray(sourceStart, sourceEnd);
    target.set(part.subarray(0, Math.max(0, target.length - targetStart)), targetStart);
    return Math.min(part.length, target.length - targetStart);
  }

  write(string, offset = 0, encoding = 'utf8') {
    if (typeof offset === 'string') { encoding = offset; offset = 0; }
    const b = Buffer._fromString(string, encoding);
    const n = Math.min(b.length, this.length - offset);
    this.set(b.subarray(0, n), offset);
    return n;
  }

  _view() { return new DataView(this.buffer, this.byteOffset, this.byteLength); }
  readUInt32BE(o = 0) { return this._view().getUint32(o, false); }
  readUInt32LE(o = 0) { return this._view().getUint32(o, true); }
  readUInt16BE(o = 0) { return this._view().getUint16(o, false); }
  readBigUInt64BE(o = 0) { return this._view().getBigUint64(o, false); }
  writeUInt32BE(v, o = 0) { this._view().setUint32(o, v, false); return o + 4; }
}

module.exports = { Buffer };
