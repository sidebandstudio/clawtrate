// The files packed in an archive, read in memory and within limits, so each can be judged as a
// file of its own (index.ts).
import { gunzipSync, inflateRawSync, zstdDecompressSync } from "node:zlib";

export type Packed = { name: string; bytes: Buffer };

/** More than this unpacked, or this many files, isn't unpacked. */
const MAX_UNPACKED_BYTES = 32 * 1024 * 1024;
const MAX_PACKED_FILES = 5000;

const startsWith = (bytes: Buffer, ...head: number[]) =>
  head.every((byte, index) => bytes[index] === byte);

const isTar = (bytes: Buffer) =>
  bytes.length >= 512 && bytes.toString("latin1", 257, 262) === "ustar";

/** 7z, RAR, xz, bzip2, compress and lz4: packed in a way nothing here unpacks. */
const isOther = (bytes: Buffer) =>
  startsWith(bytes, 0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c) ||
  startsWith(bytes, 0x52, 0x61, 0x72, 0x21, 0x1a, 0x07) ||
  startsWith(bytes, 0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00) ||
  /^BZh[1-9]1AY&SY/.test(bytes.toString("latin1", 0, 10)) ||
  startsWith(bytes, 0x1f, 0x9d) ||
  startsWith(bytes, 0x04, 0x22, 0x4d, 0x18);

/**
 * What `bytes`, the file `name`, has packed in it; undefined when it is no archive, and
 * "unreadable" for one that is locked, damaged, past the limits or of a kind not unpacked here.
 */
export function unpack(name: string, bytes: Buffer): Packed[] | "unreadable" | undefined {
  try {
    if (startsWith(bytes, 0x50, 0x4b, 0x03, 0x04) || startsWith(bytes, 0x50, 0x4b, 0x05, 0x06))
      return unzip(bytes);
    if (isTar(bytes)) return untar(bytes);
    const limit = { maxOutputLength: MAX_UNPACKED_BYTES };
    const inner = name.replace(/\.(?:gz|zst|gzip)$/i, "").replace(/\.tgz$/i, ".tar");
    if (startsWith(bytes, 0x1f, 0x8b)) return [{ name: inner, bytes: gunzipSync(bytes, limit) }];
    if (startsWith(bytes, 0x28, 0xb5, 0x2f, 0xfd))
      return [{ name: inner, bytes: zstdDecompressSync(bytes, limit) }];
    return isOther(bytes) ? "unreadable" : undefined;
  } catch {
    return "unreadable";
  }
}

/** By the list at the archive's end, as a program that opens it reads it. Throws on a damaged one. */
function unzip(bytes: Buffer): Packed[] | "unreadable" {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) return "unreadable";
  const count = bytes.readUInt16LE(end + 10);
  if (count > MAX_PACKED_FILES) return "unreadable";
  const files: Packed[] = [];
  let at = bytes.readUInt32LE(end + 16);
  let left = MAX_UNPACKED_BYTES;
  for (let index = 0; index < count; index += 1) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) return "unreadable";
    const locked = (bytes.readUInt16LE(at + 8) & 1) === 1;
    const method = bytes.readUInt16LE(at + 10);
    const packed = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    const header = bytes.readUInt32LE(at + 42);
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    if (name.endsWith("/")) continue;
    if (locked || (method !== 0 && method !== 8)) return "unreadable";
    if (bytes.readUInt32LE(header) !== 0x04034b50) return "unreadable";
    const start = header + 30 + bytes.readUInt16LE(header + 26) + bytes.readUInt16LE(header + 28);
    if (start + packed > bytes.length) return "unreadable";
    const body = bytes.subarray(start, start + packed);
    const whole = method === 0 ? body : inflateRawSync(body, { maxOutputLength: left });
    left -= whole.length;
    if (left <= 0) return "unreadable";
    files.push({ name, bytes: whole });
  }
  return files;
}

function untar(bytes: Buffer): Packed[] | "unreadable" {
  const files: Packed[] = [];
  const text = (from: number, length: number) =>
    bytes.toString("utf8", from, from + length).replace(/\0[\s\S]*$/, "");
  let long: string | undefined;
  for (let at = 0; at + 512 <= bytes.length && bytes[at] !== 0;) {
    const size = Number.parseInt(text(at + 124, 12).trim() || "0", 8);
    if (!Number.isSafeInteger(size) || files.length > MAX_PACKED_FILES) return "unreadable";
    const start = at + 512;
    if (start + size > bytes.length) return "unreadable";
    const type = String.fromCharCode(bytes[at + 156] ?? 0);
    const prefix = text(at + 345, 155);
    const body = bytes.subarray(start, start + size);
    // A long name comes in an entry before its file: GNU's `L`, or a `path` in pax's `x`.
    if (type === "L") long = body.toString("utf8").replace(/\0[\s\S]*$/, "");
    else if (type === "x") long = /^\d+ path=(.*)$/m.exec(body.toString("utf8"))?.[1] ?? long;
    else {
      if (type === "0" || type === "\0" || type === "7") {
        const short = text(at, 100);
        files.push({ name: long ?? (prefix ? `${prefix}/${short}` : short), bytes: body });
      }
      long = undefined;
    }
    at = start + Math.ceil(size / 512) * 512;
  }
  return files;
}
