// Reads the fuses of a packaged binary and compares them with what packaging
// asks for (`fuses` in config.ts). Used by the launch check, on the app as it
// was built or installed: an app whose fuses were not flipped starts just the
// same, so its starting says nothing about them.

import { FuseV1Options, FuseVersion, getCurrentFuseWire } from "@electron/fuses";
import { open } from "node:fs/promises";
import { fuses } from "./config.ts";

/** How a fuse wire marks a fuse: the characters "1" and "0". */
const ENABLE = "1".charCodeAt(0);
const DISABLE = "0".charCodeAt(0);
const FUSE_SENTINEL = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
const FUSE_HEADER_SIZE = 2;

/** The first bytes of an ELF file, which a Linux executable is. */
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

/**
 * The fuse wire in `bytes`, which start just after a fuse marker: a version, a length and that many
 * fuses. Throws an Error whose message finishes a sentence about the file.
 */
function wireAfterMarker(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== Number(FuseVersion.V1)) throw new Error("has a fuse wire of another version");
  const end = FUSE_HEADER_SIZE + (bytes[1] ?? 0);
  if (end > bytes.length) throw new Error("has its fuse wire cut short");
  return bytes.subarray(FUSE_HEADER_SIZE, end);
}

/**
 * The fuse wire read straight from a Windows or Linux executable, which holds
 * it itself. `@electron/fuses` takes any path with `.app/Contents/MacOS/` in it
 * for a macOS bundle and looks for a framework that a Windows install does not
 * have, and it reads the whole Linux executable into memory. A Linux one must
 * be the ELF program itself, not a script that starts it.
 */
async function executableFuseWire(binary: string, platform: string): Promise<Uint8Array> {
  const kind = platform === "linux" ? "Linux" : "Windows";
  const file = await open(binary, "r");
  try {
    if (platform === "linux") {
      const head = Buffer.alloc(ELF_MAGIC.length);
      await file.read(head, 0, head.length, 0);
      if (!head.equals(ELF_MAGIC)) throw new Error("The Linux executable is not an ELF file");
    }
    const buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
    let position = 0;
    let retained = 0;
    while (true) {
      const { bytesRead } = await file.read(buffer, retained, buffer.length - retained, position);
      if (bytesRead === 0)
        throw new Error(`Could not find the fuse marker in the ${kind} executable`);
      const chunk = buffer.subarray(0, retained + bytesRead);
      const marker = chunk.indexOf(FUSE_SENTINEL);
      if (marker !== -1) {
        const wire = Buffer.alloc(FUSE_HEADER_SIZE + 255);
        const wirePosition = position - retained + marker + FUSE_SENTINEL.length;
        const { bytesRead: wireBytes } = await file.read(wire, 0, wire.length, wirePosition);
        try {
          return wireAfterMarker(wire.subarray(0, wireBytes));
        } catch (error) {
          throw new Error(`The ${kind} executable ${(error as Error).message}`, { cause: error });
        }
      }
      position += bytesRead;
      retained = Math.min(chunk.length, FUSE_SENTINEL.length - 1);
      chunk.copy(buffer, 0, chunk.length - retained);
    }
  } finally {
    await file.close();
  }
}

/**
 * The fuse wire in a Linux executable's bytes, as a Debian package holds them: what follows its one
 * fuse marker. Throws an Error whose message finishes a sentence about the file.
 */
export function fuseWire(binary: Uint8Array): Uint8Array {
  const bytes = Buffer.from(binary.buffer, binary.byteOffset, binary.byteLength);
  const marker = bytes.indexOf(FUSE_SENTINEL);
  if (marker === -1 || bytes.indexOf(FUSE_SENTINEL, marker + 1) !== -1)
    throw new Error("does not have one fuse marker");
  return wireAfterMarker(bytes.subarray(marker + FUSE_SENTINEL.length));
}

/** The names of the fuses whose state in `wire` is not the one packaging sets for `platform`. */
export function wireMismatches(wire: Readonly<Record<number, number>>, platform: string): string[] {
  const wanted = fuses(platform) as unknown as Record<string, unknown>;
  return Object.entries(wanted).flatMap(([key, on]) => {
    if (!/^\d+$/.test(key)) return [];
    const option = Number(key);
    return wire[option] === (on ? ENABLE : DISABLE) ? [] : [FuseV1Options[option]!];
  });
}

/** The names of the fuses whose state in the binary is not the one packaging sets. */
export async function fuseMismatches(binary: string, platform: string): Promise<string[]> {
  const wire =
    platform === "darwin"
      ? ((await getCurrentFuseWire(binary)) as unknown as Record<number, number>)
      : platform === "win32" || platform === "linux"
        ? await executableFuseWire(binary, platform)
        : null;
  if (wire === null) throw new Error(`No packaged app is checked on ${platform}`);
  return wireMismatches(wire, platform);
}
