// Opening a picture of the conversation in the system's default app for its type (#1385).
// The page draws the picture it has on screen into a PNG and hands over those bytes, never a
// path. This process accepts only a whole PNG within `MAX_PICTURE_BYTES`, its chunks walked and
// checked, and decodes nothing: anything else is refused when it arrives, whatever the page asks.
// It writes a PNG it builds itself from that one's `IHDR`, `IDAT`s and `IEND` alone, to a file
// in Downloads or a folder the person chooses. The saved file belongs to them, even after quit.

import {
  MAX_OPENED_PICTURE_PIXELS,
  MAX_OPENED_PICTURE_SIDE,
  MAX_OPENED_PICTURES,
  MAX_PICTURE_BYTES,
  MAX_WAITING_PICTURE_OPENS,
  numberedFileName,
  type OpenPictureResult,
  type SavedPicture,
  type SavedPlace,
} from "@clawtrate/core";
import { safeFileName } from "@clawtrate/engine/safe-file-name";
import { createHash, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { crc32 } from "node:zlib";

export { MAX_OPENED_PICTURES, MAX_WAITING_PICTURE_OPENS };
/** The longest stem a picture's file name keeps, in characters and in UTF-8 bytes. */
const MAX_STEM_CHARS = 64;
const MAX_STEM_BYTES = 120;

export const NOT_A_PICTURE = "This isn't a picture this app opens.";
export const TOO_LARGE = "This picture is larger than this app opens.";
export const NOT_NOW = "Try again in a moment.";
export const NO_ANSWER = "The default app took too long to answer.";
export const NO_ROOM =
  "There isn't enough room on this computer's disk. Free some space, then try again.";
export const NOT_WRITTEN =
  "Clawtrate couldn't save a copy. Use the picture menu to save it in another folder.";
export const NO_APP = "The default app didn’t open the picture.";
/** How long the system may take to open one picture, before the next one gets its turn (#1412). */
export const OPEN_DEADLINE_MS = 20_000;

/** How a PNG begins. */
const PNG_START = "89504e470d0a1a0a";

/**
 * The PNG this process writes, built from `bytes`: its signature, its `IHDR`, its `IDAT`s in
 * order and its `IEND`, and nothing else. Null unless `bytes` is a whole PNG: every chunk's length
 * inside the buffer and its CRC right, `IHDR` first with a side of 1 to `MAX_OPENED_PICTURE_SIDE`
 * and at most `MAX_OPENED_PICTURE_PIXELS` pixels, not indexed (its palette is not kept), at least
 * one `IDAT`, and one `IEND` with nothing after it. Nothing is decoded.
 */
export function rebuiltPng(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 8 || Buffer.from(bytes.subarray(0, 8)).toString("hex") !== PNG_START)
    return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Uint8Array[] = [bytes.subarray(0, 8)];
  let images = 0;
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = view.getUint32(at);
    const end = at + 12 + length;
    if (end > bytes.length) return null;
    const type = Buffer.from(bytes.subarray(at + 4, at + 8)).toString("latin1");
    if (crc32(bytes.subarray(at + 4, end - 4)) !== view.getUint32(end - 4)) return null;
    const chunk = bytes.subarray(at, end);
    if (at === 8) {
      if (type !== "IHDR" || length !== 13) return null;
      const width = view.getUint32(at + 8);
      const height = view.getUint32(at + 12);
      const side = (each: number) => each >= 1 && each <= MAX_OPENED_PICTURE_SIDE;
      if (!side(width) || !side(height) || width * height > MAX_OPENED_PICTURE_PIXELS) return null;
      if (bytes[at + 17] === 3) return null;
      chunks.push(chunk);
    } else if (type === "IDAT") {
      images += 1;
      chunks.push(chunk);
    } else if (type === "IEND") {
      if (length !== 0 || end !== bytes.length || images === 0) return null;
      chunks.push(chunk);
      return new Uint8Array(Buffer.concat(chunks));
    } else if (type === "IHDR") return null;
    at = end;
  }
  return null;
}

type PictureHost = {
  downloads(): string;
  choose(): Promise<string | null>;
  show(path: string): void;
};

/** Asks the system to open a file in its default app: "" when it did, else the system's reason. */
export type SystemOpener = (path: string) => Promise<string>;

/** Windows' device names, which no file may be called, with or without an extension. */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

/**
 * The picture's file name: the title's last part without its own extension, every character
 * but letters, digits, spaces, `_`, `-` and brackets made `_`, at most `MAX_STEM_CHARS`
 * characters and `MAX_STEM_BYTES` bytes, then `.png`. "picture" when nothing is left, or when
 * it would be a name Windows keeps for a device.
 */
export function pictureFileName(title: unknown): string {
  const last = (typeof title === "string" ? title : "").replaceAll("\\", "/").split("/").pop()!;
  const cleaned = last
    .replace(/\.[^.]*$/, "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} _()-]+/gu, "_")
    .replace(/_+/g, "_");
  let stem = "";
  let bytes = 0;
  for (const character of Array.from(cleaned).slice(0, MAX_STEM_CHARS)) {
    bytes += Buffer.byteLength(character);
    if (bytes > MAX_STEM_BYTES) break;
    stem += character;
  }
  stem = stem.replace(/^[\s_-]+|[\s_]+$/g, "");
  const device = RESERVED.test(stem) || RESERVED.test(last.split(".")[0]!.trim());
  return `${stem && !device ? stem : "picture"}.png`;
}

const refused = (message: string): OpenPictureResult => ({ status: "failed", message });
const isFull = (error: unknown) =>
  ["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException | null)?.code ?? "");
const identity = (file: Stats) => [file.dev, file.ino, file.birthtimeMs].join(":");

// Check the actual bytes even for a same-size edit. Never open a link or another
// file that took the saved name. Bound the read to the size of the rebuilt PNG.
async function unchanged(path: string, id: string, bytes: Uint8Array) {
  const matches = (info: Stats) =>
    info.isFile() && info.nlink === 1 && identity(info) === id && info.size === bytes.length;
  if (!matches(await lstat(path))) return false;
  const file = await open(path, "r");
  try {
    if (!matches(await file.stat())) return false;
    const copy = Buffer.alloc(bytes.length);
    const { bytesRead } = await file.read(copy);
    return bytesRead === bytes.length && copy.equals(bytes) && matches(await lstat(path));
  } finally {
    await file.close();
  }
}

// Takes away a file this process made. A link or another file that took its name stays.
async function removeOwn(path: string, id: string) {
  const info = await lstat(path);
  if (info.isFile() && identity(info) === id) await rm(path);
}

/** A receipt holds a number and file identity, never a path supplied to the opener. */
export async function savePicture(root: string, folder: string, name: string, bytes: Uint8Array) {
  const dir = await realpath(folder);
  const candidate = (n: number) => join(dir, n === 1 ? name : numberedFileName(name, n));
  const hash = createHash("sha256")
    .update(JSON.stringify([dir, name]))
    .update(bytes)
    .digest("hex");
  const receipt = join(root, hash);
  const previous = await readFile(receipt, "utf8").catch(() => null);
  if (previous) {
    const [value, id] = previous.split("\n");
    const n = Number(value);
    if (
      id &&
      Number.isSafeInteger(n) &&
      n > 0 &&
      (await unchanged(candidate(n), id, bytes).catch(() => false))
    )
      return candidate(n);
  }
  for (let n = 1; ; n++) {
    const path = candidate(n);
    const file = await open(path, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return null;
      throw error;
    });
    if (!file) continue;
    let made: Stats | null = null;
    try {
      await file.writeFile(bytes);
      await file.sync();
      made = await file.stat();
      await file.close();
    } catch (error) {
      // The unfinished file goes again (#8968). Whatever fails here, the first error is the reason.
      made ??= await file.stat().catch(() => null);
      await file.close().catch(() => {});
      if (made) await removeOwn(path, identity(made)).catch(() => {});
      throw error;
    }
    const id = identity(made);
    // A missing receipt can cost a second copy, never an overwrite.
    const temp = join(root, randomUUID());
    try {
      await mkdir(root, { recursive: true, mode: 0o700 });
      await writeFile(temp, [n, id].join("\n"), { mode: 0o600, flag: "wx" });
      await rename(temp, receipt).catch(() => rm(temp, { force: true }));
    } catch {
      /* The picture itself is saved. */
    }
    if (!(await unchanged(path, id, bytes))) throw new Error(NOT_NOW);
    return path;
  }
}

export class OpenedPictures {
  /** Recent reveal actions expire. The files stay where the person saved them. */
  private readonly folders = new Map<string, readonly string[]>();
  /** The requests waiting their turn, the one being opened included, each with its file's name. */
  private readonly waiting: Array<{ name: string; bytes: Uint8Array }> = [];
  private last: Promise<unknown> = Promise.resolve();
  private readonly root: string;
  private readonly host: PictureHost;
  private readonly openWith: SystemOpener;
  private readonly deadline: number;

  constructor(
    root: string,
    host: PictureHost,
    openWith: SystemOpener,
    deadline = OPEN_DEADLINE_MS,
  ) {
    this.root = root;
    this.host = host;
    this.openWith = openWith;
    this.deadline = deadline;
  }

  /** Check what the page handed over now, then open it in its turn, one at a time. */
  open(raw: unknown): Promise<OpenPictureResult> {
    const file = raw as { name?: unknown; data?: unknown } | null;
    const data = file?.data;
    if (!(data instanceof ArrayBuffer)) return Promise.resolve(refused(NOT_A_PICTURE));
    if (data.byteLength > MAX_PICTURE_BYTES) return Promise.resolve(refused(TOO_LARGE));
    const bytes = rebuiltPng(new Uint8Array(data));
    if (!bytes) return Promise.resolve(refused(NOT_A_PICTURE));
    if (this.waiting.length >= MAX_WAITING_PICTURE_OPENS) return Promise.resolve(refused(NOT_NOW));
    // Only the file's short name is kept, made now from whatever came as the title.
    const request = { name: safeFileName(pictureFileName(file?.name)), bytes };
    this.waiting.push(request);
    const next = this.last
      .then(() => this.openOne(request.name, request.bytes))
      .finally(() => this.waiting.splice(this.waiting.indexOf(request), 1));
    this.last = next.catch(() => {});
    return next;
  }

  async show(id: unknown): Promise<boolean> {
    for (const path of (typeof id === "string" && this.folders.get(id)) || []) {
      if (!(await lstat(path).catch(() => null))?.isFile()) continue;
      this.host.show(path);
      return true;
    }
    return false;
  }

  /** Keeps where a save put its files, in order: `show` shows the first that is still there. */
  remember(paths: readonly string[]): SavedPlace {
    const id = randomUUID();
    if (this.folders.size >= MAX_OPENED_PICTURES)
      this.folders.delete(this.folders.keys().next().value!);
    this.folders.set(id, paths);
    return {
      id,
      showLabel:
        process.platform === "darwin"
          ? "Show in Finder"
          : process.platform === "win32"
            ? "Show in File Explorer"
            : "Show in folder",
    };
  }

  private async openOne(name: string, bytes: Uint8Array): Promise<OpenPictureResult> {
    let path: string;
    let downloads = true;
    try {
      path = await savePicture(this.root, this.host.downloads(), name, bytes);
    } catch {
      downloads = false;
      try {
        const folder = await this.host.choose();
        if (!folder) return { status: "cancelled" };
        path = await savePicture(this.root, folder, name, bytes);
      } catch (error) {
        return refused(isFull(error) ? NO_ROOM : NOT_WRITTEN);
      }
    }
    const saved: SavedPicture = { ...this.remember([path]), downloads };
    // System errors may include the full path. The saved file can still be revealed.
    const answer = await this.answered(path).catch(() => "failed");
    if (!answer) return { status: "opened", saved };
    return {
      status: "failed",
      message: answer === NO_ANSWER ? NO_ANSWER : NO_APP,
      saved,
    };
  }

  /** The system's answer for `path`, or `NO_ANSWER` when none has come by the deadline. */
  private async answered(path: string): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve(NO_ANSWER), this.deadline);
    });
    try {
      return await Promise.race([this.openWith(path), late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
