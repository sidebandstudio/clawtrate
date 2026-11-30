// Opening a picture of the conversation in the system's default app for its type (#1385).
// The page hands over the picture's bytes, never a path. This process checks from the bytes
// that they are one of the picture types a conversation draws, writes them to a file of its own
// making in a fresh folder of the app's temporary folder, under a name it makes from a safe
// form of the title and the extension of the bytes' real type, and asks the system to open that
// file. Anything else is refused here, whatever the page asks. At most `MAX_OPENED_PICTURES`
// are kept, each at most `MAX_PICTURE_BYTES`; all of them go when the app starts and quits.

import {
  MAX_PICTURE_BYTES,
  PICTURE_EXTENSIONS,
  pictureTypeOf,
  type OpenPictureResult,
} from "@clawtrate/core";
import { dirname, join } from "node:path";

/** The most pictures kept for the default app at once: an older one's file goes first. */
export const MAX_OPENED_PICTURES = 20;
/** The longest stem a picture's file name keeps, in characters. */
const MAX_STEM_CHARS = 64;

export const NOT_A_PICTURE = "This isn't a picture this app opens.";
export const TOO_LARGE = "This picture is larger than this app opens.";

/** The file operations opening a picture uses, so a test can watch them. */
export type OpenedPictureFs = {
  mkdir(path: string, options: { recursive: true; mode: number }): Promise<unknown>;
  mkdtemp(prefix: string): Promise<string>;
  writeFile(path: string, data: Uint8Array, options: { flag: "wx"; mode: number }): Promise<void>;
  rm(path: string, options: { recursive: true; force: true }): Promise<void>;
  /** Removes the folder and everything in it, at once: the app may be about to exit. */
  rmSync(path: string, options: { recursive: true; force: true }): void;
};

/** Asks the system to open a file in its default app: "" when it did, else the system's reason. */
export type SystemOpener = (path: string) => Promise<string>;

/**
 * The picture's file name: the title's last part without its own extension, every character
 * but letters, digits, spaces, `_`, `-` and brackets made `_`, at most `MAX_STEM_CHARS`, then
 * the extension of `type`, the type the bytes really are. "picture" when nothing is left.
 */
export function pictureFileName(title: unknown, type: string): string {
  const last = (typeof title === "string" ? title : "").replaceAll("\\", "/").split("/").pop()!;
  const cleaned = last
    .replace(/\.[^.]*$/, "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} _()-]+/gu, "_")
    .replace(/_+/g, "_");
  const stem = Array.from(cleaned)
    .slice(0, MAX_STEM_CHARS)
    .join("")
    .replace(/^[\s_-]+|[\s_]+$/g, "");
  return `${stem || "picture"}.${PICTURE_EXTENSIONS[type]}`;
}

/** The pictures opened in the default app, kept under `root`, one fresh folder each. */
export class OpenedPictures {
  private readonly folders: string[] = [];
  private last: Promise<unknown> = Promise.resolve();
  private readonly root: string;
  private readonly fs: OpenedPictureFs;
  private readonly openWith: SystemOpener;

  constructor(root: string, fs: OpenedPictureFs, openWith: SystemOpener) {
    this.root = root;
    this.fs = fs;
    this.openWith = openWith;
  }

  /** Open what the page handed over, one at a time, so the bound holds. */
  open(raw: unknown): Promise<OpenPictureResult> {
    const next = this.last.then(() => this.openOne(raw));
    this.last = next.catch(() => {});
    return next;
  }

  private async openOne(raw: unknown): Promise<OpenPictureResult> {
    const file = raw as { name?: unknown; data?: unknown } | null;
    const data = file?.data;
    if (!(data instanceof ArrayBuffer)) return { status: "failed", message: NOT_A_PICTURE };
    if (data.byteLength > MAX_PICTURE_BYTES) return { status: "failed", message: TOO_LARGE };
    const bytes = new Uint8Array(data);
    const type = pictureTypeOf(bytes);
    if (type === null) return { status: "failed", message: NOT_A_PICTURE };
    try {
      await this.fs.mkdir(this.root, { recursive: true, mode: 0o700 });
      const folder = await this.fs.mkdtemp(join(this.root, "picture-"));
      this.folders.push(folder);
      while (this.folders.length > MAX_OPENED_PICTURES)
        await this.fs.rm(this.folders.shift()!, { recursive: true, force: true });
      const path = join(folder, pictureFileName(file?.name, type));
      if (dirname(path) !== folder || dirname(folder) !== this.root)
        return { status: "failed", message: NOT_A_PICTURE };
      await this.fs.writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      const refused = await this.openWith(path);
      return refused ? { status: "failed", message: refused } : { status: "opened" };
    } catch (error) {
      return { status: "failed", message: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Remove every picture kept, and the folder: when the app starts and when it quits. */
  clear(): void {
    this.folders.length = 0;
    this.fs.rmSync(this.root, { recursive: true, force: true });
  }
}
