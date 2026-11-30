// Opening a picture of the conversation in the system's default app for its type (#1385).
// The page draws the picture it has on screen into a PNG and hands over those bytes, never a
// path. This process accepts only a whole PNG within `MAX_PICTURE_BYTES` and decodes nothing:
// anything else is refused when it arrives, whatever the page asks. It writes the PNG to a file
// of its own making, in a fresh folder of its own inside the app's data folder, under a name it
// makes from a safe form of the title, and asks the system to open that file. At most
// `MAX_WAITING_PICTURE_OPENS` requests wait, at most `MAX_OPENED_PICTURES` files are kept, and
// all of them go when the app starts and quits. Clearing never throws: what can't be removed
// still counts, and while the bound can't be kept a new open is refused.

import {
  MAX_OPENED_PICTURES,
  MAX_PICTURE_BYTES,
  MAX_WAITING_PICTURE_OPENS,
  type OpenPictureResult,
} from "@clawtrate/core";
import { dirname, join } from "node:path";

export { MAX_OPENED_PICTURES, MAX_WAITING_PICTURE_OPENS };
/** The longest stem a picture's file name keeps, in characters and in UTF-8 bytes. */
const MAX_STEM_CHARS = 64;
const MAX_STEM_BYTES = 120;

export const NOT_A_PICTURE = "This isn't a picture this app opens.";
export const TOO_LARGE = "This picture is larger than this app opens.";
export const NOT_NOW = "Try again in a moment.";

const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** The `IEND` chunk: a length of 0, its type and its CRC, the last twelve bytes of a whole PNG. */
const PNG_END = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

/** Whether the bytes begin as a PNG and end with its `IEND` chunk. */
export function isWholePng(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_START.length + PNG_END.length) return false;
  const end = bytes.length - PNG_END.length;
  return (
    PNG_START.every((byte, at) => bytes[at] === byte) &&
    PNG_END.every((byte, at) => bytes[end + at] === byte)
  );
}

type Entry = { isDirectory(): boolean; isSymbolicLink(): boolean };

/** The file operations opening a picture uses, so a test can watch them or make them fail. */
export type OpenedPictureFs = {
  lstat(path: string): Promise<Entry>;
  mkdir(path: string, options: { mode: number }): Promise<unknown>;
  mkdtemp(prefix: string): Promise<string>;
  realpath(path: string): Promise<string>;
  writeFile(path: string, data: Uint8Array, options: { flag: "wx"; mode: number }): Promise<void>;
  rm(path: string, options: { recursive: true; force: true }): Promise<void>;
  // Clearing is synchronous: the app may be about to exit.
  lstatSync(path: string): Entry;
  unlinkSync(path: string): void;
  rmSync(path: string, options: { recursive: true; force: true }): void;
  readdirSync(path: string): string[];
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
const missing = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code === "ENOENT";

/** The pictures opened in the default app, kept under `root`, one fresh folder each. */
export class OpenedPictures {
  /** The folders on disk, oldest first: one is forgotten only once it has been removed. */
  private readonly folders: string[] = [];
  /** The requests waiting their turn, the one being opened included. */
  private readonly waiting: Array<{ name: unknown; bytes: Uint8Array }> = [];
  /** Clearing couldn't tell what is in `root`: nothing is opened until it is cleared again. */
  private unknown = false;
  private last: Promise<unknown> = Promise.resolve();
  private readonly root: string;
  private readonly fs: OpenedPictureFs;
  private readonly openWith: SystemOpener;

  constructor(root: string, fs: OpenedPictureFs, openWith: SystemOpener) {
    this.root = root;
    this.fs = fs;
    this.openWith = openWith;
  }

  /** Check what the page handed over now, then open it in its turn, one at a time. */
  open(raw: unknown): Promise<OpenPictureResult> {
    const file = raw as { name?: unknown; data?: unknown } | null;
    const data = file?.data;
    if (!(data instanceof ArrayBuffer)) return Promise.resolve(refused(NOT_A_PICTURE));
    if (data.byteLength > MAX_PICTURE_BYTES) return Promise.resolve(refused(TOO_LARGE));
    const bytes = new Uint8Array(data);
    if (!isWholePng(bytes)) return Promise.resolve(refused(NOT_A_PICTURE));
    if (this.waiting.length >= MAX_WAITING_PICTURE_OPENS) return Promise.resolve(refused(NOT_NOW));
    const request = { name: file?.name, bytes };
    this.waiting.push(request);
    const next = this.last
      .then(() => this.openOne(request.name, request.bytes))
      .finally(() => this.waiting.splice(this.waiting.indexOf(request), 1));
    this.last = next.catch(() => {});
    return next;
  }

  private async openOne(name: unknown, bytes: Uint8Array): Promise<OpenPictureResult> {
    try {
      if (!(await this.makeRoom())) return refused(NOT_NOW);
      const root = await this.ownRoot();
      if (!root) return refused(NOT_NOW);
      const folder = await this.fs.mkdtemp(join(this.root, "picture-"));
      this.folders.push(folder);
      // Where it really is, links followed, must be directly inside the folder that is ours.
      const real = await this.fs.realpath(folder);
      if (dirname(real) !== root) return refused(NOT_NOW);
      const path = join(real, pictureFileName(name));
      if (dirname(path) !== real) return refused(NOT_NOW);
      await this.fs.writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      const answer = await this.openWith(path);
      return answer ? refused(answer) : { status: "opened" };
    } catch (error) {
      return refused(error instanceof Error ? error.message : String(error));
    }
  }

  /** Below the bound, removing the oldest first; false while that can't be done. */
  private async makeRoom(): Promise<boolean> {
    if (this.unknown) return false;
    while (this.folders.length >= MAX_OPENED_PICTURES) {
      try {
        await this.fs.rm(this.folders[0]!, { recursive: true, force: true });
      } catch {
        return false;
      }
      this.folders.shift();
    }
    return true;
  }

  /** `root`'s real path once it is a folder and not a link, made if missing; else null. */
  private async ownRoot(): Promise<string | null> {
    let entry: Entry;
    try {
      entry = await this.fs.lstat(this.root);
    } catch (error) {
      if (!missing(error)) throw error;
      await this.fs.mkdir(this.root, { mode: 0o700 });
      entry = await this.fs.lstat(this.root);
    }
    if (entry.isSymbolicLink() || !entry.isDirectory()) return null;
    return this.fs.realpath(this.root);
  }

  /**
   * Remove every picture kept and the folder: when the app starts and when it quits. Never
   * throws. A link or file standing at `root` is unlinked, never followed; what can't be
   * removed is still counted against the bound.
   */
  clear(): void {
    this.folders.length = 0;
    this.unknown = false;
    try {
      let entry: Entry;
      try {
        entry = this.fs.lstatSync(this.root);
      } catch (error) {
        if (missing(error)) return;
        throw error;
      }
      if (entry.isSymbolicLink() || !entry.isDirectory()) return this.fs.unlinkSync(this.root);
      try {
        return this.fs.rmSync(this.root, { recursive: true, force: true });
      } catch {
        // One at a time below, so what stays is known and counted.
      }
      for (const name of this.fs.readdirSync(this.root)) {
        const path = join(this.root, name);
        try {
          this.fs.rmSync(path, { recursive: true, force: true });
        } catch {
          this.folders.push(path);
        }
      }
    } catch {
      this.unknown = true;
    }
  }
}
