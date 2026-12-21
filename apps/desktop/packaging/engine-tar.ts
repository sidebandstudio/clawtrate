// The tarballs `pnpm engine:package` writes, and the archives it reads: Node.js tarballs and the
// `ar` archives Debian packages are. Written here, not by the system's `tar` or `ar`, whose flags
// and output differ between macOS and Linux: the same entries give the same bytes on every
// computer with the same Node.js.
import { gzipSync, gunzipSync } from "node:zlib";

/** One entry to write: a file with its bytes, or a folder (a path ending in `/`, no data). */
export interface TarEntry {
  path: string;
  mode: number;
  data?: Uint8Array;
}

const BLOCK = 512;

function field(header: Buffer, offset: number, length: number, text: string): void {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > length) throw new Error(`A tar header field does not fit: ${text}`);
  bytes.copy(header, offset);
}

/** An octal number in `length` bytes: zero-padded digits and a NUL. */
const octal = (value: number, length: number) => value.toString(8).padStart(length - 1, "0");

/** The path as ustar's `prefix` and `name`, split at a `/`; throws when it can't fit. */
function splitPath(path: string): { prefix: string; name: string } {
  if (Buffer.byteLength(path) <= 100) return { prefix: "", name: path };
  // A folder's trailing `/` stays with its name.
  const body = path.endsWith("/") ? path.slice(0, -1) : path;
  for (let at = body.lastIndexOf("/"); at > 0; at = body.lastIndexOf("/", at - 1)) {
    const prefix = path.slice(0, at);
    const name = path.slice(at + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { prefix, name };
  }
  throw new Error(`${path} is too long for a tar entry.`);
}

function header(entry: TarEntry, mtime: number): Buffer {
  const out = Buffer.alloc(BLOCK);
  const folder = entry.data === undefined;
  const { prefix, name } = splitPath(entry.path);
  field(out, 0, 100, name);
  field(out, 100, 8, octal(entry.mode, 8));
  field(out, 108, 8, octal(0, 8));
  field(out, 116, 8, octal(0, 8));
  field(out, 124, 12, octal(folder ? 0 : entry.data!.length, 12));
  field(out, 136, 12, octal(mtime, 12));
  out.fill(0x20, 148, 156);
  field(out, 156, 1, folder ? "5" : "0");
  field(out, 257, 6, "ustar");
  field(out, 263, 2, "00");
  // User and group names stay empty.
  field(out, 329, 8, octal(0, 8));
  field(out, 337, 8, octal(0, 8));
  field(out, 345, 155, prefix);
  let sum = 0;
  for (const byte of out) sum += byte;
  field(out, 148, 8, `${octal(sum, 7)}\0 `);
  return out;
}

/**
 * A ustar archive of `entries`, sorted by path, every one owned by uid and gid 0 with empty
 * names and modified at `mtime` (seconds), ended by two empty blocks.
 */
export function writeTar(entries: readonly TarEntry[], mtime: number): Buffer {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const parts: Uint8Array[] = [];
  for (const entry of sorted) {
    parts.push(header(entry, mtime));
    if (entry.data && entry.data.length) {
      parts.push(entry.data);
      const pad = (BLOCK - (entry.data.length % BLOCK)) % BLOCK;
      if (pad) parts.push(Buffer.alloc(pad));
    }
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

/** `bytes` gzipped with a header that names no time (mtime 0) and the same system (Unix) everywhere. */
export function gzipFixed(bytes: Uint8Array): Buffer {
  const out = gzipSync(bytes, { level: 9 });
  out.fill(0, 4, 8);
  out[9] = 3;
  return out;
}

/** One entry read back: its path, type (`0` file, `2` link, `5` folder, …), mode and bytes. */
export interface ReadEntry {
  path: string;
  type: string;
  /** What a link (`1` or `2`) points to; empty for other entries. */
  linkname: string;
  mode: number;
  uid: number;
  gid: number;
  uname: string;
  gname: string;
  mtime: number;
  data: Buffer;
}

const text = (block: Buffer, offset: number, length: number) => {
  const slice = block.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? length : end).toString("utf8");
};

function number(block: Buffer, offset: number, length: number): number {
  // GNU's base-256 form, for sizes past octal's eleven digits.
  if (block[offset]! & 0x80) {
    let value = block[offset]! & 0x7f;
    for (let i = 1; i < length; i++) value = value * 256 + block[offset + i]!;
    return value;
  }
  const digits = text(block, offset, length).trim();
  return digits ? parseInt(digits, 8) : 0;
}

/**
 * Every entry of a tarball, with pax (`x`) and GNU (`L`) long names applied. The archive's own
 * headers that carry them, and global (`g`) ones, are not listed.
 */
export function readTar(bytes: Uint8Array): ReadEntry[] {
  const tar = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: ReadEntry[] = [];
  let longName: string | null = null;
  for (let at = 0; at + BLOCK <= tar.length;) {
    const block = tar.subarray(at, at + BLOCK);
    if (block.every((byte) => byte === 0)) break;
    const type = text(block, 156, 1) || "0";
    const size = number(block, 124, 12);
    const data = tar.subarray(at + BLOCK, at + BLOCK + size);
    if (data.length !== size) throw new Error("The tarball ends inside an entry.");
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    // The linkname in the next header can be just the first 100 bytes of the target.
    const pax = type === "x" || type === "g" ? data.toString("utf8") : null;
    if (type === "K" || (pax !== null && /(?:^|\n)\d+ linkpath=/.test(pax)))
      throw new Error("The tarball has an extended link target.");
    if (type === "g") continue;
    if (pax !== null) {
      const path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(pax);
      if (path) longName = path[1]!;
      continue;
    }
    if (type === "L") {
      longName = text(data, 0, data.length);
      continue;
    }
    const ustar = text(block, 257, 6) === "ustar";
    const prefix = ustar ? text(block, 345, 155) : "";
    const name = text(block, 0, 100);
    entries.push({
      path: longName ?? (prefix ? `${prefix}/${name}` : name),
      type,
      linkname: text(block, 157, 100),
      mode: number(block, 100, 8),
      uid: number(block, 108, 8),
      gid: number(block, 116, 8),
      uname: text(block, 265, 32),
      gname: text(block, 297, 32),
      mtime: number(block, 136, 12),
      data,
    });
    longName = null;
  }
  return entries;
}

/** Every entry of a gzipped tarball, as `readTar` reads them. */
export const readTarGz = (gz: Uint8Array): ReadEntry[] => readTar(gunzipSync(gz));

/** One member of an `ar` archive: its name and bytes. */
export interface ArMember {
  name: string;
  data: Buffer;
}

const AR_MAGIC = "!<arch>\n";
const AR_HEADER = 60;

/**
 * The members of a common `ar` archive, as a Debian package is one: the magic line, then each
 * member's 60-byte header (name, times, owner, mode, decimal size, "`\n") and its bytes, padded
 * to an even length. A GNU name's closing `/` is dropped. Throws on anything that doesn't fit.
 */
export function readAr(bytes: Uint8Array): ArMember[] {
  const ar = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ar.subarray(0, AR_MAGIC.length).toString("latin1") !== AR_MAGIC)
    throw new Error("it does not start as an ar archive");
  const members: ArMember[] = [];
  for (let at = AR_MAGIC.length; at < ar.length;) {
    if (at + AR_HEADER > ar.length) throw new Error("it ends inside a member's header");
    const header = ar.subarray(at, at + AR_HEADER).toString("latin1");
    const size = header.slice(48, 58).trim();
    if (header.slice(58, 60) !== "`\n" || !/^\d{1,10}$/.test(size))
      throw new Error("a member's header is not an ar header");
    const start = at + AR_HEADER;
    const end = start + Number(size);
    if (end > ar.length) throw new Error("it ends inside a member");
    members.push({
      name: header.slice(0, 16).trim().replace(/\/$/, ""),
      data: ar.subarray(start, end),
    });
    at = end + (end % 2);
  }
  return members;
}
