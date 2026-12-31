// Whether a Windows update fits on the drives it uses, looked at before Restart to Update hands it
// over (#8655). The installer takes the old version out before it unpacks the new one, so one that
// runs out of space leaves no working app.
//
// What it takes (extractAppPackage.nsh in app-builder-lib 26.18.1): the installer writes its archive
// to the temporary folder and unpacks it there, then copies the app into the install folder, where
// the old one is gone by then. When that copy fails, it clears the unpacked one and unpacks straight into the
// install folder. So with both folders on one drive an update still fits in the archive and one
// copy of the app, less the old one. Only less than that is refused, and the person is asked to free
// enough for the usual way, with both copies.
//
// In a folder that Windows compresses, a file being written holds back its full size a second time,
// and Windows gives that back too late for the installer. An update there takes twice as much, and
// only the last way in is asked for.
//
// The new app's size is read from the installer. Whatever can't be read, the update goes on, unless
// there are signs that Windows compresses the drive. The old app counts as all that its folder
// holds, so a person's own files there can let one through too.

import { randomUUID } from "node:crypto";
import { open, realpath, stat, statfs, writeFile, type FileHandle } from "node:fs/promises";
import { join, win32 } from "node:path";
import { lstat, readdir, rm } from "../update-tree-fs.ts";

/** A drive with too little room, such as `C:`, null without a sure name, and the bytes to free on it. */
export interface Shortfall {
  readonly drive: string | null;
  readonly bytes: number;
}

/** The drive's identity, and the bytes this person may still write on it. */
export type Drive = (folder: string) => Promise<{ id: unknown; free: number }>;
const drive: Drive = async (folder) => {
  const [{ dev }, { bavail, bsize }] = await Promise.all([stat(folder), statfs(folder)]);
  return { id: dev, free: bavail * bsize };
};

/** The archive follows the installer's own program, a few hundred KB. */
const PROGRAM_MAX = 4 * 1024 * 1024;
const SIGNATURE = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
const START = 32;

/**
 * The size of the app's archive inside an installer, and of the app it unpacks to. The archive is
 * 7z with LZMA2, whose every chunk begins with its packed and unpacked size, so nothing is unpacked.
 * Null for a file of any other shape: the chunks have to end exactly where the archive says.
 */
export async function installerSizes(
  path: string,
): Promise<{ archive: number; app: number } | null> {
  const file = await open(path);
  try {
    const program = await bytes(file, 0, PROGRAM_MAX);
    for (let at = -1; (at = program.indexOf(SIGNATURE, at + 1)) >= 4;) {
      // NSIS writes a file's length before it, which tells the archive from its signature elsewhere.
      const archive = program.readUInt32LE(at - 4);
      const start = program.subarray(at, at + START);
      if (start.length < START) return null;
      const next = Number(start.readBigUInt64LE(12));
      if (START + next + Number(start.readBigUInt64LE(20)) !== archive) continue;
      // The list of files is packed too, right after the files themselves.
      const list = await bytes(file, at + START + next, 11);
      if (list[0] !== 0x17 || list[1] !== 0x06) return null;
      const packed = sevenZipNumber(list.subarray(2));
      const app = packed === null ? null : await unpackedSize(file, at + START, packed);
      return app === null ? null : { archive, app };
    }
    return null;
  } finally {
    await file.close();
  }
}

async function bytes(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/** 7z's number: the first byte's leading ones count the bytes that follow, lowest first. */
function sevenZipNumber(from: Buffer): number | null {
  const first = from[0] ?? 0xff;
  const more = Math.clz32(~(first << 24));
  if (more > 6 || from.length <= more) return null;
  const low = more ? from.readUIntLE(1, more) : 0;
  return low + (first & (0x7f >> more)) * 2 ** (8 * more);
}

/** The LZMA2 streams in `length` bytes from `start`, unpacked. */
async function unpackedSize(file: FileHandle, start: number, length: number) {
  let total = 0;
  let at = start;
  while (at < start + length) {
    const head = await bytes(file, at, 5);
    const control = head[0];
    if (control === undefined) return null;
    if (control === 0) at += 1;
    else if (head.length < 5) return null;
    else if (control >= 0x80) {
      total += ((control & 0x1f) << 16) + head.readUInt16BE(1) + 1;
      at += (control >= 0xc0 ? 6 : 5) + head.readUInt16BE(3) + 1;
    } else if (control < 3) {
      const size = head.readUInt16BE(1) + 1;
      total += size;
      at += 3 + size;
    } else return null;
  }
  return at === start + length ? total : null;
}

/** What the old version gives back, and whether Windows compresses it: then it takes less than its size. */
async function installedSize(app: string): Promise<{ onDrive: number; compressed: boolean }> {
  let size = 0;
  let onDrive = 0;
  for (const entry of await readdir(app, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = await lstat(join(entry.parentPath, entry.name));
    size += file.size;
    onDrive += file.blocks * 512;
  }
  return { onDrive, compressed: onDrive < size };
}

/**
 * Whether Windows compresses what is written in a folder. Node can't read that setting, so a small
 * file of zeros is written there and taken away again. Null without an answer.
 */
async function compresses(folder: string): Promise<boolean | null> {
  const file = join(folder, `clawtrate-room-${randomUUID()}.tmp`);
  try {
    await writeFile(file, Buffer.alloc(64 * 1024), { flag: "wx", flush: true });
    const { size, blocks } = await lstat(file);
    return blocks * 512 < size;
  } catch {
    return null;
  } finally {
    await rm(file, { force: true }).catch(() => {});
  }
}

/**
 * The letter of the drive a folder is really on. A link in its path can lead to another drive, and a
 * drive can be mounted in a folder with no letter of its own, so the letter has to be that same drive.
 */
async function letterOf(folder: string, id: unknown, read: Drive, real: typeof resolved) {
  try {
    const { root } = win32.parse(await real(folder));
    return /^[a-z]:\\$/i.test(root) && (await read(root)).id === id ? root.slice(0, 2) : null;
  } catch {
    return null;
  }
}
const resolved = (path: string): Promise<string> => realpath(path);

/**
 * For what no size above counts: the installer's plug-ins, both uninstallers, and the rest of each
 * file's last block. A few MB by its scripts, so freeing just what is asked for is enough.
 */
const BESIDE = 10 * 1024 * 1024;

/** The room that writing `bytes` takes. Compressed, the margin is doubled too: measured on Windows, 10 MB was tight. */
const room = (bytes: number, compressed: boolean): number =>
  compressed ? 2 * (bytes + 2 * BESIDE) : bytes + BESIDE;

/** Null when the update fits, or when that can't be told. Only tests replace `read` and `real`. */
export async function updateShortfall(
  installer: string,
  app: string,
  temporary: string,
  read: Drive = drive,
  real = resolved,
): Promise<Shortfall | null> {
  try {
    const sizes = await installerSizes(installer);
    if (!sizes) return null;
    const both = sizes.archive + sizes.app;
    const [there, here] = await Promise.all([read(temporary), read(app)]);
    if (Math.min(there.free, here.free) >= room(both, true)) return null;
    const [found, squeezed] = await Promise.all([
      installedSize(app).catch(() => null),
      compresses(temporary),
    ]);
    if (!found && !squeezed) return null;
    const old = found ?? { onDrive: 0, compressed: false };
    const one = there.id === here.id;
    // No answer alone stops nobody. With an old app that Windows compresses, the careful side is taken.
    const compressed = squeezed || (old.compressed && (one || squeezed === null));
    const unpacked = room(both, compressed);
    const installed = found ? room(sizes.app, old.compressed) - old.onDrive : 0;
    const least = unpacked - old.onDrive;
    const needs = one
      ? [{ folder: app, ...here, least, usual: compressed ? least : least + sizes.app }]
      : [
          { folder: temporary, ...there, least: unpacked, usual: unpacked },
          { folder: app, ...here, least: installed, usual: installed },
        ];
    const short = needs.find(({ free, least }) => free < least);
    if (!short) return null;
    return {
      drive: await letterOf(short.folder, short.id, read, real),
      bytes: short.usual - short.free,
    };
  } catch {
    return null;
  }
}

/** What is asked for is rounded up to this. */
const STEP = 50 * 1024 * 1024;

export function noRoomWords({ drive, bytes }: Shortfall): { message: string; detail: string } {
  const megabytes = Math.ceil(bytes / STEP) * 50;
  return {
    message: `There isn't enough room on ${drive ? `drive ${drive}` : "the disk"} for the update.`,
    detail: `Free up about ${megabytes} MB there, then choose Restart to Update again.`,
  };
}
