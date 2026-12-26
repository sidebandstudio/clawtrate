// Made-up keys for the key-file tests, put together as the test runs so that none stands in the
// source. Each has a real one's form and opens nothing.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { deflateRawSync, gzipSync } from "node:zlib";
import { tempDir } from "../../../test/temp-dir.ts";

/** `length` characters that read as a key's: always the same ones for the same `seed`. */
export function madeUp(length: number, seed = 1): string {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let state = seed * 7919;
  return Array.from({ length }, () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return letters[Math.floor(state / 65536) % letters.length];
  }).join("");
}

/** `length` characters as a sum or a key in hexadecimal has them. */
export const madeUpHex = (length: number, seed = 1): string =>
  Buffer.from(madeUp(length, seed))
    .toString("hex")
    .replace(/(.)(.)/g, "$2")
    .slice(0, length);

const DASHES = "-".repeat(5);

/** A key block of `kind`, its body cut into lines as programs write it. */
export function keyBlock(kind = "PRIVATE KEY", body = madeUp(320)): string {
  const lines = body.match(/.{1,64}/g) ?? [];
  return [`${DASHES}BEGIN ${kind}${DASHES}`, ...lines, `${DASHES}END ${kind}${DASHES}`, ""].join(
    "\n",
  );
}

/** A database file with `tables`, as bytes. */
export function databaseOf(tables: string): Buffer {
  const path = join(tempDir("key-files-"), "made-up.sqlite");
  const db = new DatabaseSync(path);
  db.exec(tables);
  db.close();
  return readFileSync(path);
}

/** A zip archive of `files`. */
export function zipOf(files: Record<string, string | Buffer>): Buffer {
  const bodies: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const whole = Buffer.from(content);
    const packed = deflateRawSync(whole);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(whole.length, 22);
    head.writeUInt16LE(Buffer.byteLength(name), 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(whole.length, 24);
    entry.writeUInt16LE(Buffer.byteLength(name), 28);
    entry.writeUInt32LE(at, 42);
    bodies.push(head, Buffer.from(name), packed);
    list.push(entry, Buffer.from(name));
    at += 30 + Buffer.byteLength(name) + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(Buffer.concat(list).length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...bodies, ...list, end]);
}

/**
 * A zip archive with a list of `count` files that all lead to the same packed bytes, which are
 * `size` long and unpack to nothing.
 */
export function zipOfOne(count: number, size: number): Buffer {
  // Empty blocks, four in five bytes, and one that says it is the last.
  const block = Buffer.from([0x02, 0x08, 0x20, 0x80, 0x00]);
  const packed = Buffer.concat([Buffer.alloc(size - (size % 5), block), Buffer.from([0x03, 0x00])]);
  const head = Buffer.alloc(31);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(8, 8);
  head.writeUInt32LE(packed.length, 18);
  head.writeUInt16LE(1, 26);
  head.write("a", 30);
  const entry = Buffer.alloc(47);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(8, 10);
  entry.writeUInt32LE(packed.length, 20);
  entry.writeUInt16LE(1, 28);
  entry.write("a", 46);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(entry.length * count, 12);
  end.writeUInt32LE(head.length + packed.length, 16);
  return Buffer.concat([head, packed, Buffer.alloc(entry.length * count, entry), end]);
}

/** One entry of a tar archive; its size as `body` has it, or as `size` says. */
export type TarEntry = { name: string; body?: string; type?: string; size?: string };

/** A tar archive of `entries`. */
export function tarOf(entries: TarEntry[]): Buffer {
  const parts = entries.flatMap(({ name, body = "", type = "0", size }) => {
    const bytes = Buffer.from(body);
    const head = Buffer.alloc(512);
    head.write(name, 0, 100);
    head.write(size ?? bytes.length.toString(8).padStart(11, "0"), 124);
    head.write(type, 156);
    head.write("ustar\0", 257);
    return [head, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512)];
  });
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

/** A tar archive of `files`, packed as `.tar.gz` is. */
export const tarGzOf = (files: Record<string, string>): Buffer =>
  gzipSync(tarOf(Object.entries(files).map(([name, body]) => ({ name, body }))));
