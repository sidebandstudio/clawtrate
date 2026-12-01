// The zip a Word document is (F-650), read within bounds. Its own directory is checked before
// anything is inflated: at most `MAX_DOCX_ENTRIES` entries, each declaring at most
// `MAX_DOCX_ENTRY_BYTES` and all of them together at most `MAX_DOCX_UNPACKED_BYTES`. The same
// bounds hold again while an entry inflates, since a directory can lie: an entry that unpacks to
// more than it declared, or past the budget left, is stopped there. An entry's name is only ever
// a key to look it up by; nothing here touches a file system. Inflating is the platform's own
// `DecompressionStream`, in the page or its worker.

import { MAX_DOCX_ENTRIES, MAX_DOCX_ENTRY_BYTES, MAX_DOCX_UNPACKED_BYTES } from "@clawtrate/core";

/** Why a zip isn't read: each is one plain reason, never shown as it is. */
export class ZipRefused extends Error {}

type Entry = {
  method: number;
  offset: number;
  packed: number;
  size: number;
};

export type Zip = {
  /** The entries' names, as the directory lists them. */
  names: string[];
  has(name: string): boolean;
  /**
   * The entry's bytes, at most `limit` (and never past its own declared size or the budget left);
   * null when the zip has no such entry.
   */
  read(name: string, limit?: number): Promise<Uint8Array | null>;
};

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** The zip in `bytes`, its directory read and checked; throws `ZipRefused` otherwise. */
export function openZip(bytes: Uint8Array): Zip {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const inside = (at: number, length: number) =>
    at >= 0 && length >= 0 && at + length <= bytes.length;

  // The end record is in the last 22 bytes, or before a comment of at most 65,535.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65_535); at -= 1) {
    if (u32(at) === EOCD) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new ZipRefused("no end record");
  const disk = u16(end + 4);
  const startDisk = u16(end + 6);
  const count = u16(end + 10);
  const directorySize = u32(end + 12);
  const directoryAt = u32(end + 16);
  // Split zips and zip64 are never what a Word document is.
  if (disk !== 0 || startDisk !== 0 || u16(end + 8) !== count) throw new ZipRefused("split");
  if (count === 0xffff || directoryAt === 0xffffffff) throw new ZipRefused("zip64");
  if (count > MAX_DOCX_ENTRIES) throw new ZipRefused("too many entries");
  if (!inside(directoryAt, directorySize)) throw new ZipRefused("directory outside");

  const entries = new Map<string, Entry>();
  const names: string[] = [];
  const decoder = new TextDecoder();
  let declared = 0;
  let at = directoryAt;
  for (let n = 0; n < count; n += 1) {
    if (!inside(at, 46) || u32(at) !== CENTRAL) throw new ZipRefused("directory entry");
    const flags = u16(at + 8);
    const method = u16(at + 10);
    const packed = u32(at + 20);
    const size = u32(at + 24);
    const nameLength = u16(at + 28);
    const extraLength = u16(at + 30);
    const commentLength = u16(at + 32);
    const offset = u32(at + 42);
    if (!inside(at + 46, nameLength + extraLength + commentLength)) throw new ZipRefused("name");
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;
    if (flags & 0x1) throw new ZipRefused("encrypted");
    if (size === 0xffffffff || packed === 0xffffffff) throw new ZipRefused("zip64");
    if (size > MAX_DOCX_ENTRY_BYTES) throw new ZipRefused("entry too large");
    declared += size;
    if (declared > MAX_DOCX_UNPACKED_BYTES) throw new ZipRefused("too large unpacked");
    // Two entries of one name would make what is read depend on which is found first.
    if (entries.has(name)) throw new ZipRefused("duplicate entry");
    entries.set(name, { method, offset, packed, size });
    names.push(name);
  }

  let budget = MAX_DOCX_UNPACKED_BYTES;
  return {
    names,
    has: (name) => entries.has(name),
    async read(name, limit = MAX_DOCX_ENTRY_BYTES) {
      const entry = entries.get(name);
      if (!entry) return null;
      const { method, offset, packed, size } = entry;
      if (size > limit) throw new ZipRefused("entry over its limit");
      if (!inside(offset, 30) || u32(offset) !== LOCAL) throw new ZipRefused("local header");
      const start = offset + 30 + u16(offset + 26) + u16(offset + 28);
      if (!inside(start, packed)) throw new ZipRefused("data outside");
      const data = bytes.subarray(start, start + packed);
      // At most what it declared, its limit and what the budget has left.
      const most = Math.min(size, limit, budget);
      let out: Uint8Array;
      if (method === 0) {
        if (packed !== size || size > most) throw new ZipRefused("stored size");
        out = data.slice();
      } else if (method === 8) {
        out = await inflate(data, most);
        if (out.length !== size) throw new ZipRefused("size not as declared");
      } else throw new ZipRefused("method");
      budget -= out.length;
      return out;
    },
  };
}

/** Raw deflate data inflated, stopped the moment it passes `most` bytes. */
export async function inflate(data: Uint8Array, most: number): Promise<Uint8Array> {
  const stream = new Blob([new Uint8Array(data)])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > most) {
        await reader.cancel();
        throw new ZipRefused("unpacks past its bound");
      }
      parts.push(value);
    }
  } catch (error) {
    if (error instanceof ZipRefused) throw error;
    throw new ZipRefused("not deflate data");
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
