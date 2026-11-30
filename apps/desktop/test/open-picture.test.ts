// #1385: a picture opened in the default app reaches this process as a PNG the page drew. Only a
// whole PNG is written, to a file of this process's making in a fresh folder of the app's own
// data folder, under a name made from a safe form of its title. The system's "open" is a
// stand-in that records the path: nothing is opened in another app. Every folder is inside the
// test's own temporary folder, links included.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_OPENED_PICTURES,
  MAX_WAITING_PICTURE_OPENS,
  NOT_A_PICTURE,
  NOT_NOW,
  OpenedPictures,
  type OpenedPictureFs,
  pictureFileName,
  TOO_LARGE,
} from "../src/main/open-picture.ts";
import { tempDir } from "../../../test/temp-dir.ts";

/** A whole PNG of one pixel. */
const PNG = [
  ...Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0xff, 0xd9];
const GIF = [...Buffer.from("GIF89a"), 1, 0, 1, 0, 0x3b];
const WEBP = [...Buffer.from("RIFF"), 20, 0, 0, 0, ...Buffer.from("WEBPVP8 ")];

const buffer = (bytes: number[] | Uint8Array) => new Uint8Array(bytes).buffer as ArrayBuffer;

const REAL: OpenedPictureFs = {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  writeFile,
  rm,
  lstatSync,
  unlinkSync,
  rmSync,
  readdirSync: (path) => readdirSync(path),
};

function setUp(options: { answer?: string; fs?: Partial<OpenedPictureFs> } = {}) {
  const data = tempDir("clawtrate-open-picture-");
  const root = join(data, "opened-pictures");
  const opened: string[] = [];
  const pictures = new OpenedPictures(root, { ...REAL, ...options.fs }, (path) => {
    opened.push(path);
    return Promise.resolve(options.answer ?? "");
  });
  return { data, root, opened, pictures };
}

/** The one file opened: inside a folder of its own directly under `root`, with exactly `bytes`. */
function openedFile(root: string, path: string, bytes: number[]) {
  expect(dirname(dirname(path))).toBe(realpathSync(root));
  expect(readdirSync(dirname(path))).toEqual([basename(path)]);
  expect([...readFileSync(path)]).toEqual(bytes);
  return basename(path);
}

const failing = (code: string) => () => {
  throw Object.assign(new Error(code), { code });
};

describe("a picture opened in the default app", () => {
  it("#1385: only a whole PNG is written and opened, whatever it is named; anything else is refused and nothing is written", async () => {
    const { root, opened, pictures } = setUp();
    expect(await pictures.open({ name: "photo.jpg", data: buffer(PNG) })).toEqual({
      status: "opened",
    });
    expect(openedFile(root, opened[0]!, PNG)).toBe("photo.png");
    rmSync(root, { recursive: true });
    const cut = PNG.slice(0, -1);
    for (const [name, bytes] of [
      ["photo.png", JPEG],
      ["loop.png", GIF],
      ["sketch.png", WEBP],
      ["cut.png", cut],
      ["no end.png", PNG.slice(0, 33)],
      ["after the end.png", [...PNG, 0x3c, 0x73, 0x76, 0x67, 0x3e]],
      ["harbour.png", [...Buffer.from("#!/bin/sh\necho hi\n")]],
      ["drawing.png", [...Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")]],
      ["empty.png", []],
      ["short.png", PNG.slice(0, 8)],
    ] as const) {
      expect(await pictures.open({ name, data: buffer([...bytes]) })).toEqual({
        status: "failed",
        message: NOT_A_PICTURE,
      });
    }
    for (const raw of [null, "harbour.png", { name: "harbour.png", data: PNG }]) {
      expect(await pictures.open(raw)).toEqual({ status: "failed", message: NOT_A_PICTURE });
    }
    const large = new Uint8Array(5_242_881);
    large.set(PNG);
    large.set(PNG.slice(-12), large.length - 12);
    expect(await pictures.open({ name: "large.png", data: large.buffer })).toEqual({
      status: "failed",
      message: TOO_LARGE,
    });
    expect(opened).toHaveLength(1);
    expect(existsSync(root)).toBe(false);
  });

  it("#1385: the folder is the app's own; a link standing in its place is never followed, written through or cleared through", async () => {
    const { data, root, opened, pictures } = setUp();
    const elsewhere = join(data, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "keep.txt"), "kept");
    symlinkSync(elsewhere, root);
    expect(await pictures.open({ name: "harbour.png", data: buffer(PNG) })).toEqual({
      status: "failed",
      message: NOT_NOW,
    });
    expect(opened).toEqual([]);
    expect(readdirSync(elsewhere)).toEqual(["keep.txt"]);
    // Clearing unlinks the link itself and leaves what it pointed at.
    pictures.clear();
    expect(existsSync(root)).toBe(false);
    expect(readdirSync(elsewhere)).toEqual(["keep.txt"]);
    // A file standing there is unlinked too; then the folder is made, the app's own.
    writeFileSync(root, "not a folder");
    pictures.clear();
    expect(existsSync(root)).toBe(false);
    expect(await pictures.open({ name: "harbour.png", data: buffer(PNG) })).toEqual({
      status: "opened",
    });
    expect(openedFile(root, opened[0]!, PNG)).toBe("harbour.png");
    expect(lstatSync(root).isDirectory()).toBe(true);
    // A picture's own folder replaced by a link is unlinked when it is the oldest to go.
    const first = dirname(opened[0]!);
    rmSync(first, { recursive: true });
    symlinkSync(elsewhere, first);
    for (let each = 1; each <= MAX_OPENED_PICTURES; each++)
      await pictures.open({ name: `picture ${each}.png`, data: buffer(PNG) });
    expect(existsSync(first)).toBe(false);
    expect(readdirSync(elsewhere)).toEqual(["keep.txt"]);
  });

  it(`#1385: at most ${MAX_WAITING_PICTURE_OPENS} opens wait; one more is refused at once, and a size is checked as it arrives`, async () => {
    const { data } = setUp();
    let release = () => {};
    const held = new Promise<string>((resolve) => (release = () => resolve("")));
    const pictures = new OpenedPictures(join(data, "opened-pictures"), REAL, () => held);
    const waiting = Array.from({ length: MAX_WAITING_PICTURE_OPENS }, (_, each) =>
      pictures.open({ name: `picture ${each}.png`, data: buffer(PNG) }),
    );
    const settled = (promise: Promise<unknown>) =>
      Promise.race([promise.then(() => true), new Promise((done) => setTimeout(done, 50, false))]);
    expect(await settled(waiting[0]!)).toBe(false);
    const more = pictures.open({ name: "one more.png", data: buffer(PNG) });
    expect(await settled(more)).toBe(true);
    expect(await more).toEqual({ status: "failed", message: NOT_NOW });
    expect(NOT_NOW).toBe("Try again in a moment.");
    const large = pictures.open({ name: "large.png", data: new ArrayBuffer(5_242_881) });
    expect(await settled(large)).toBe(true);
    expect(await large).toEqual({ status: "failed", message: TOO_LARGE });
    release();
    expect(await Promise.all(waiting)).toEqual(waiting.map(() => ({ status: "opened" })));
    // With the line empty again, an open is taken.
    expect(await pictures.open({ name: "again.png", data: buffer(PNG) })).toEqual({
      status: "opened",
    });
  });

  it(`#1385: a folder is forgotten only once it is removed, and at ${MAX_OPENED_PICTURES} an open that can't make room is refused`, async () => {
    let removing = false;
    const { root, opened, pictures } = setUp({
      fs: {
        rm: (path, options) => (removing ? rm(path, options) : Promise.reject(new Error("busy"))),
      },
    });
    for (let each = 0; each < MAX_OPENED_PICTURES; each++)
      await pictures.open({ name: `picture ${each}.png`, data: buffer(PNG) });
    expect(await pictures.open({ name: "one more.png", data: buffer(PNG) })).toEqual({
      status: "failed",
      message: NOT_NOW,
    });
    expect(readdirSync(root)).toHaveLength(MAX_OPENED_PICTURES);
    expect(opened).toHaveLength(MAX_OPENED_PICTURES);
    expect(existsSync(opened[0]!)).toBe(true);
    // Once the oldest can go, it goes and the new one is opened.
    removing = true;
    expect(await pictures.open({ name: "one more.png", data: buffer(PNG) })).toEqual({
      status: "opened",
    });
    expect(readdirSync(root)).toHaveLength(MAX_OPENED_PICTURES);
    expect(existsSync(opened[0]!)).toBe(false);
  });

  it("#1385: a file's name is cut by its bytes and is never one of Windows' device names", async () => {
    const long = pictureFileName(`${"𝒜".repeat(70)}.png`);
    expect(long).toBe(`${"𝒜".repeat(30)}.png`);
    expect(Buffer.byteLength(long)).toBeLessThan(128);
    // And the system takes it: the file is written under that name and opened.
    const { root, opened, pictures } = setUp();
    expect(await pictures.open({ name: `${"𝒜".repeat(70)}.png`, data: buffer(PNG) })).toEqual({
      status: "opened",
    });
    expect(openedFile(root, opened[0]!, PNG)).toBe(long);
    expect(pictureFileName(`${"a".repeat(300)}.png`)).toBe(`${"a".repeat(64)}.png`);
    for (const name of ["CON", "con.png", "Prn.txt", "aux", "NUL.tar.gz", "com1.png", "LPT9"])
      expect(pictureFileName(name)).toBe("picture.png");
    for (const [name, expected] of [
      ["console.png", "console.png"],
      ["com10.png", "com10.png"],
      ["my con.png", "my con.png"],
    ] as const)
      expect(pictureFileName(name)).toBe(expected);
  });

  it("#1385: clearing never throws: what it can't remove still counts, and while the bound can't be kept an open is refused", async () => {
    let held = false;
    const { root, opened, pictures } = setUp({
      fs: {
        rm: (path, options) => (held ? Promise.reject(new Error("held")) : rm(path, options)),
        rmSync: (path, options) => (held ? failing("EBUSY")() : rmSync(path, options)),
      },
    });
    for (let each = 0; each < MAX_OPENED_PICTURES; each++)
      await pictures.open({ name: `picture ${each}.png`, data: buffer(PNG) });
    held = true;
    // At start, as at quit: nothing could be removed, and the app goes on.
    expect(() => pictures.clear()).not.toThrow();
    expect(readdirSync(root)).toHaveLength(MAX_OPENED_PICTURES);
    expect(await pictures.open({ name: "one more.png", data: buffer(PNG) })).toEqual({
      status: "failed",
      message: NOT_NOW,
    });
    expect(opened).toHaveLength(MAX_OPENED_PICTURES);
    // A folder it can't even look at: still no throw, and nothing opened until it is cleared.
    const blind = new OpenedPictures(root, { ...REAL, lstatSync: failing("EACCES") }, () =>
      Promise.resolve(""),
    );
    expect(() => blind.clear()).not.toThrow();
    expect(await blind.open({ name: "harbour.png", data: buffer(PNG) })).toEqual({
      status: "failed",
      message: NOT_NOW,
    });
    // Once they can go, the next clear removes them all.
    held = false;
    pictures.clear();
    expect(existsSync(root)).toBe(false);
  });

  it("#1385: the file stays inside the app's folder whatever the title holds", async () => {
    const { root, opened, pictures } = setUp();
    for (const [name, expected] of [
      ["../../../etc/passwd.png", "passwd.png"],
      ["..\\..\\Windows\\win.png", "win.png"],
      ["folder/inner/harbour.png", "harbour.png"],
      ["..", "picture.png"],
      ["../..", "picture.png"],
      ["/", "picture.png"],
      [".hidden.png", "hidden.png"],
      ["report.final.v2.png", "report_final_v2.png"],
      ["-rf .png", "rf.png"],
      ["a\u0000b\u001fc\u007f.png", "a_b_c.png"],
      ["~/name$(whoami).png", "name_(whoami).png"],
      ["", "picture.png"],
      [42, "picture.png"],
    ] as const) {
      expect(await pictures.open({ name, data: buffer(PNG) })).toEqual({ status: "opened" });
      expect(openedFile(root, opened.at(-1)!, PNG)).toBe(expected);
    }
    // Every file is in its own folder, each directly under the app's.
    expect(new Set(opened.map((path) => dirname(path))).size).toBe(opened.length);
    expect(readdirSync(root)).toHaveLength(opened.length);
  });

  it(`#1385: at most ${MAX_OPENED_PICTURES} are kept, the oldest going first, and all go at start and quit`, async () => {
    const { root, opened, pictures } = setUp();
    for (let each = 0; each <= MAX_OPENED_PICTURES; each++)
      await pictures.open({ name: `picture ${each}.png`, data: buffer(PNG) });
    expect(readdirSync(root)).toHaveLength(MAX_OPENED_PICTURES);
    expect(existsSync(opened[0]!)).toBe(false);
    expect(existsSync(opened.at(-1)!)).toBe(true);
    pictures.clear();
    expect(existsSync(root)).toBe(false);
    // Opened again after a clear, it starts over.
    await pictures.open({ name: "again.png", data: buffer(PNG) });
    expect(readdirSync(root)).toHaveLength(1);
  });

  it("#1385: the system's refusal is the answer", async () => {
    const { pictures } = setUp({ answer: "No application knows how to open this file." });
    expect(await pictures.open({ name: "harbour.png", data: buffer(PNG) })).toEqual({
      status: "failed",
      message: "No application knows how to open this file.",
    });
  });
});
