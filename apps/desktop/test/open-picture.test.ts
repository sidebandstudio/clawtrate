// #1385: a picture opened in the default app reaches this process as a PNG the page drew. Only a
// whole PNG is written, to a file of this process's making in a stand-in
// Downloads folder, under a name made from a safe form of its title. The system's "open" is a
// stand-in that records the path: nothing is opened in another app. Every folder is inside the
// test's own temporary folder, links included.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type * as FilePromises from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  MAX_OPENED_PICTURES,
  MAX_WAITING_PICTURE_OPENS,
  NO_ANSWER,
  NO_APP,
  NO_ROOM,
  NOT_A_PICTURE,
  NOT_NOW,
  NOT_WRITTEN,
  OpenedPictures,
  pictureFileName,
  savePicture,
  TOO_LARGE,
} from "../src/main/open-picture.ts";
import { tempDir } from "../../../test/temp-dir.ts";

/** Stand-ins for a disk that fails. Unset, every call goes to the real one. */
const disk = vi.hoisted(() => ({
  /** Takes the place of writing the file a save has just made. */
  write: undefined as ((path: string, file: FilePromises.FileHandle) => Promise<void>) | undefined,
  remove: undefined as ((path: string) => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof FilePromises>();
  return {
    ...fs,
    open: async (path: string, flags?: string, mode?: number) => {
      const file = await fs.open(path, flags, mode);
      const { write } = disk;
      if (flags === "wx" && write) file.writeFile = () => write(path, file);
      return file;
    },
    rm: (path: string, options?: { force?: boolean }) =>
      disk.remove ? disk.remove(path) : fs.rm(path, options),
  };
});
afterEach(() => {
  disk.write = undefined;
  disk.remove = undefined;
});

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

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** One PNG chunk: its length, type, data and CRC. */
function chunk(type: string, data: number[] | Uint8Array = [], crc?: number): number[] {
  const body = [...Buffer.from(type, "latin1"), ...data];
  const word = (value: number) => [...Buffer.from(new Uint32Array([value]).buffer).reverse()];
  return [...word(data.length), ...body, ...word(crc ?? crc32(Buffer.from(body)))];
}
const ihdr = (width: number, height: number, colour = 6) =>
  chunk("IHDR", [
    ...Buffer.from(new Uint32Array([width]).buffer).reverse(),
    ...Buffer.from(new Uint32Array([height]).buffer).reverse(),
    8,
    colour,
    0,
    0,
    0,
  ]);
/** A 3 by 2 RGBA picture's rows, each with its filter byte, as a PNG stores them. */
const ROWS = Uint8Array.from([
  0,
  ...Array(12).keys(),
  0,
  ...Array.from({ length: 12 }, (_, at) => 200 - at),
]);
const DEFLATED = [...deflateSync(ROWS)];
const half = Math.floor(DEFLATED.length / 2);
const IDATS = [...chunk("IDAT", DEFLATED.slice(0, half)), ...chunk("IDAT", DEFLATED.slice(half))];
const IEND = chunk("IEND");

/** Each chunk's type, in order, after the signature. */
function chunkTypes(bytes: Uint8Array): string[] {
  const types: string[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at < bytes.length; at += 12 + view.getUint32(at))
    types.push(Buffer.from(bytes.subarray(at + 4, at + 8)).toString("latin1"));
  return types;
}

function setUp(options: { answer?: string; choose?: () => Promise<string | null> } = {}) {
  const data = realpathSync(tempDir("clawtrate-open-picture-"));
  const root = join(data, "Downloads");
  mkdirSync(root);
  const opened: string[] = [];
  const shown: string[] = [];
  const host = {
    downloads: () => root,
    choose:
      options.choose ??
      (async () => {
        throw new Error("Unexpected folder picker");
      }),
    show: (file: string) => {
      shown.push(file);
    },
  };
  const restart = () =>
    new OpenedPictures(join(data, "receipts"), host, (path) => {
      opened.push(path);
      return Promise.resolve(options.answer ?? "");
    });
  return { data, root, host, opened, shown, pictures: restart(), restart };
}

/** The one file opened: directly under `root`, with exactly `bytes`. */
function openedFile(root: string, path: string, bytes: number[]) {
  expect(dirname(path)).toBe(realpathSync(root));
  expect([...readFileSync(path)]).toEqual(bytes);
  return basename(path);
}

describe("a picture opened in the default app", () => {
  it("#7508: reopening uses the checked download across launches and keeps edits and other files", async () => {
    const { root, opened, pictures, restart, shown } = setUp();
    const file = { name: "../harbour.jpg", data: buffer(PNG) };
    const original = join(root, "harbour.png");
    writeFileSync(original, "unrelated");
    const result = await pictures.open(file);
    expect(result).toMatchObject({ status: "opened", saved: { downloads: true } });
    const second = join(root, "harbour 2.png");
    expect(opened).toEqual([second]);
    if (result.status !== "opened") throw new Error("Not opened");
    expect(await pictures.show(original)).toBe(false);
    expect(await pictures.show(result.saved.id)).toBe(true);
    expect(shown).toEqual([second]);
    await restart().open(file);
    expect(opened[1]).toBe(second);
    const edited = Buffer.alloc(PNG.length, 3);
    writeFileSync(second, edited);
    const next = restart();
    await next.open(file);
    expect(opened[2]).toBe(join(root, "harbour 3.png"));
    for (let i = 0; i <= MAX_OPENED_PICTURES; i++) await next.open({ ...file, name: i + ".png" });
    expect(readFileSync(original, "utf8")).toBe("unrelated");
    expect(readFileSync(second)).toEqual(edited);
    await restart().open(file);
    expect(opened.at(-1)).toBe(opened[2]);
  });

  it("#8996: a saved file is shown while a file stands at its path, edited or saved again too, and never once moved, deleted or a link", async () => {
    const { data, pictures, shown } = setUp();
    const at = (name: string) => join(data, name);
    const saved = (name: string) => {
      writeFileSync(at(name), name);
      return pictures.remember([at(name)]).id;
    };
    const first = saved("plan.docx");
    const again = saved("plan.docx");
    expect(again).not.toBe(first);
    // As a program does that saves over a file by putting a new one in its place.
    writeFileSync(at("edited"), "edited");
    renameSync(at("edited"), at("plan.docx"));
    expect([await pictures.show(first), await pictures.show(again)]).toEqual([true, true]);
    expect(shown.splice(0)).toEqual([at("plan.docx"), at("plan.docx")]);

    const moved = saved("moved.pdf");
    renameSync(at("moved.pdf"), at("elsewhere.pdf"));
    const deleted = saved("deleted.pdf");
    unlinkSync(at("deleted.pdf"));
    const link = saved("link.pdf");
    unlinkSync(at("link.pdf"));
    symlinkSync(at("elsewhere.pdf"), at("link.pdf"));
    const folder = saved("folder.pdf");
    unlinkSync(at("folder.pdf"));
    mkdirSync(at("folder.pdf"));
    for (const id of [moved, deleted, link, folder]) expect(await pictures.show(id)).toBe(false);
    expect(shown).toEqual([]);
  });

  it.each([
    ["darwin", "Show in Finder"],
    ["win32", "Show in File Explorer"],
    ["linux", "Show in folder"],
  ])("#8996: on %s a saved file's button says what a picture's does", async (platform, label) => {
    const { data, pictures } = setUp();
    const own = Object.getOwnPropertyDescriptor(process, "platform")!;
    onTestFinished(() => void Object.defineProperty(process, "platform", own));
    Object.defineProperty(process, "platform", { ...own, value: platform });
    expect(pictures.remember([join(data, "one.txt")]).showLabel).toBe(label);
    expect(await pictures.open({ name: "two.png", data: buffer(PNG) })).toMatchObject({
      saved: { showLabel: label },
    });
  });

  it(`#8996: pictures and files share the ${MAX_OPENED_PICTURES} places kept, and the oldest goes first`, async () => {
    const { data, pictures } = setUp();
    const path = join(data, "one.txt");
    writeFileSync(path, "one");
    const ids = Array.from({ length: MAX_OPENED_PICTURES }, () => pictures.remember([path]).id);
    expect(await pictures.show(ids[0])).toBe(true);
    await pictures.open({ name: "one.png", data: buffer(PNG) });
    expect(await pictures.show(ids[0])).toBe(false);
    expect(await pictures.show(ids[1])).toBe(true);
  });

  it("#7508: a link replacing the download is never opened, even with matching bytes", async () => {
    const { root, pictures, opened } = setUp();
    const file = { name: "one.png", data: buffer(PNG) };
    await pictures.open(file);
    const other = join(root, "other.png");
    writeFileSync(other, Buffer.from(PNG));
    unlinkSync(opened[0]!);
    symlinkSync(other, opened[0]!);
    await pictures.open(file);
    expect(opened[1]).toBe(join(root, "one 2.png"));
    expect(lstatSync(opened[0]!).isSymbolicLink()).toBe(true);
  });

  it("#8087: a failed copy points to the picture menu even when only a preview can be saved", async () => {
    const { root, pictures } = setUp({ choose: async () => root });
    rmSync(root, { recursive: true });
    expect(await pictures.open({ name: "hill.png", data: buffer(PNG) })).toEqual({
      status: "failed",
      message: "Clawtrate couldn't save a copy. Use the picture menu to save it in another folder.",
    });
  });

  it("#7508: only unavailable Downloads asks for a folder and cancellation or failed saves open nothing", async () => {
    let chosen: string | null = null;
    let asked = 0;
    const { root, data, pictures, opened } = setUp({
      choose: async () => {
        asked++;
        return chosen;
      },
    });
    const file = { name: "one.png", data: buffer(PNG) };
    await pictures.open(file);
    expect(asked).toBe(0);
    rmSync(root, { recursive: true });
    expect(await pictures.open(file)).toEqual({ status: "cancelled" });
    chosen = join(data, "missing");
    expect(await pictures.open(file)).toEqual({
      status: "failed",
      message: "Clawtrate couldn't save a copy. Use the picture menu to save it in another folder.",
    });
    expect(opened).toHaveLength(1);
    chosen = join(data, "other");
    mkdirSync(chosen);
    writeFileSync(join(chosen, "one.png"), "mine");
    expect(await pictures.open(file)).toMatchObject({
      status: "opened",
      saved: { downloads: false },
    });
    expect(opened[1]).toBe(join(chosen, "one 2.png"));
    expect(readFileSync(join(chosen, "one.png"), "utf8")).toBe("mine");
    expect(asked).toBe(3);
  });

  it("#8968: a save that fails takes its own unfinished file away and leaves the files that were there", async () => {
    const { root, data, pictures, opened } = setUp({ choose: async () => join(data, "other") });
    const other = join(data, "other");
    mkdirSync(other);
    writeFileSync(join(root, "one.png"), "mine");
    writeFileSync(join(other, "one.png"), "mine too");
    const begun: string[] = [];
    disk.write = async (path, file) => {
      await file.write(Buffer.from(PNG.slice(0, 20)));
      begun.push(path);
      throw Object.assign(new Error("EIO"), { code: "EIO" });
    };
    const file = { name: "one.png", data: buffer(PNG) };
    expect(await pictures.open(file)).toEqual({
      status: "failed",
      message: "Clawtrate couldn't save a copy. Use the picture menu to save it in another folder.",
    });
    expect(begun).toEqual([join(root, "one 2.png"), join(other, "one 2.png")]);
    expect(opened).toEqual([]);
    for (const [folder, words] of [
      [root, "mine"],
      [other, "mine too"],
    ] as const) {
      expect(readdirSync(folder)).toEqual(["one.png"]);
      expect(readFileSync(join(folder, "one.png"), "utf8")).toBe(words);
    }
    // Trying again takes the same name: no unfinished file is in its way.
    disk.write = undefined;
    expect(await pictures.open(file)).toMatchObject({ status: "opened" });
    expect(opened).toEqual([join(root, "one 2.png")]);
  });

  it("#8968: a file or a link that took the unfinished file's name stays when the save fails", async () => {
    const { root, data } = setUp();
    const theirs = join(data, "theirs.png");
    writeFileSync(theirs, "theirs");
    for (const [name, replace] of [
      ["file.png", (path: string) => writeFileSync(path, "theirs")],
      ["link.png", (path: string) => symlinkSync(theirs, path)],
    ] as const) {
      disk.write = async (path) => {
        unlinkSync(path);
        replace(path);
        throw new Error("EIO");
      };
      await expect(savePicture(data, root, name, Uint8Array.from(PNG))).rejects.toThrow("EIO");
      expect(readFileSync(join(root, name), "utf8")).toBe("theirs");
    }
    expect(lstatSync(join(root, "link.png")).isSymbolicLink()).toBe(true);
  });

  it("#8968: a failed save gives the write's own reason, also when its file can't be closed or taken away", async () => {
    const { root, data } = setUp();
    const full = Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    const refusedToGo: string[] = [];
    disk.remove = async (path) => {
      refusedToGo.push(path);
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    };
    disk.write = async (_path, file) => {
      const close = file.close.bind(file);
      file.close = async () => {
        await close();
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      };
      throw full;
    };
    await expect(savePicture(data, root, "one.png", Uint8Array.from(PNG))).rejects.toBe(full);
    expect(refusedToGo).toEqual([join(root, "one.png")]);
  });

  it("#1385: only a whole PNG is written and opened, whatever it is named; anything else is refused and nothing is written", async () => {
    const { root, opened, pictures } = setUp();
    expect(await pictures.open({ name: "photo.jpg", data: buffer(PNG) })).toMatchObject({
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

  it("#1385: what is written is a PNG the host builds from IHDR, the IDATs and IEND alone; a picture that isn't whole is refused", async () => {
    const { root, opened, pictures } = setUp();
    const handed = [
      ...SIGNATURE,
      ...ihdr(3, 2),
      ...chunk("iCCP", [...Buffer.from("made-up profile"), 0, 0, 1, 2, 3]),
      ...chunk("tEXt", [...Buffer.from("Comment"), 0, ...Buffer.from("made-up words")]),
      ...IDATS,
      ...chunk("tIME", [7, 234, 11, 30, 3, 0, 0]),
      ...IEND,
    ];
    expect(await pictures.open({ name: "sketch.png", data: buffer(handed) })).toMatchObject({
      status: "opened",
    });
    const written = readFileSync(opened[0]!);
    expect(chunkTypes(written)).toEqual(["IHDR", "IDAT", "IDAT", "IEND"]);
    expect([...written]).toEqual([...SIGNATURE, ...ihdr(3, 2), ...IDATS, ...IEND]);
    // Its pixels are the picture's own: the rows its image data holds.
    const data = Buffer.concat(
      [0, 1].map((each) => {
        const at = 8 + ihdr(3, 2).length + (each ? 12 + half : 0);
        return written.subarray(at + 8, at + 8 + (each ? DEFLATED.length - half : half));
      }),
    );
    expect([...inflateSync(data)]).toEqual([...ROWS]);
    rmSync(root, { recursive: true });

    const whole = (...chunks: number[][]) => [...SIGNATURE, ...chunks.flat()];
    const badCrc = chunk("IDAT", DEFLATED, 1);
    const longer = chunk("IDAT", DEFLATED);
    longer.splice(0, 4, 0, 0, 0x10, 0);
    for (const bytes of [
      [...SIGNATURE, ...IEND],
      whole(ihdr(3, 2), longer, IEND),
      whole(ihdr(3, 2), badCrc, IEND),
      whole(ihdr(16_385, 1), IDATS, IEND),
      whole(ihdr(16_384, 16_384), IDATS, IEND),
      whole(ihdr(0, 2), IDATS, IEND),
      whole(ihdr(3, 2, 3), chunk("PLTE", [0, 0, 0]), IDATS, IEND),
      whole(ihdr(3, 2), IDATS, IEND, IEND),
      [...whole(ihdr(3, 2), IDATS, IEND), 0],
      whole(ihdr(3, 2), IEND),
      whole(IDATS, ihdr(3, 2), IEND),
      whole(ihdr(3, 2), ihdr(3, 2), IDATS, IEND),
      whole(ihdr(3, 2), IDATS),
    ]) {
      expect(await pictures.open({ name: "sketch.png", data: buffer(bytes) })).toEqual({
        status: "failed",
        message: NOT_A_PICTURE,
      });
    }
    expect(opened).toHaveLength(1);
    expect(existsSync(root)).toBe(false);
  });

  it("#1385: a waiting request keeps only its file's short name, made as it arrives", async () => {
    const { data, host } = setUp();
    let release = () => {};
    const held = new Promise<string>((resolve) => (release = () => resolve("")));
    const paths: string[] = [];
    const pictures = new OpenedPictures(join(data, "opened-pictures"), host, (path) => {
      paths.push(path);
      return held;
    });
    const open = [
      pictures.open({ name: `${"a".repeat(100_000)}.png`, data: buffer(PNG) }),
      pictures.open({ name: { toString: () => "harbour.png" }, data: buffer(PNG) }),
    ];
    const kept = (pictures as unknown as { waiting: Array<{ name: unknown }> }).waiting;
    expect(kept.map((each) => each.name)).toEqual([`${"a".repeat(64)}.png`, "picture.png"]);
    release();
    await Promise.all(open);
    expect(paths.map((path) => basename(path))).toEqual([`${"a".repeat(64)}.png`, "picture.png"]);
  });

  it(`#1385: at most ${MAX_WAITING_PICTURE_OPENS} opens wait; one more is refused at once, and a size is checked as it arrives`, async () => {
    const { data, host } = setUp();
    let release = () => {};
    const held = new Promise<string>((resolve) => (release = () => resolve("")));
    const pictures = new OpenedPictures(join(data, "opened-pictures"), host, () => held);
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
    expect(await Promise.all(waiting)).toMatchObject(waiting.map(() => ({ status: "opened" })));
    // With the line empty again, an open is taken.
    expect(await pictures.open({ name: "again.png", data: buffer(PNG) })).toMatchObject({
      status: "opened",
    });
  });

  it("#1385: a file's name is cut by its bytes and is never one of Windows' device names", async () => {
    const long = pictureFileName(`${"𝒜".repeat(70)}.png`);
    expect(long).toBe(`${"𝒜".repeat(30)}.png`);
    expect(Buffer.byteLength(long)).toBeLessThan(128);
    // And the system takes it: the file is written under that name and opened.
    const { root, opened, pictures } = setUp();
    expect(await pictures.open({ name: `${"𝒜".repeat(70)}.png`, data: buffer(PNG) })).toMatchObject(
      {
        status: "opened",
      },
    );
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

  it("#1385: the file stays inside Downloads whatever the title holds", async () => {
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
      expect(await pictures.open({ name, data: buffer(PNG) })).toMatchObject({ status: "opened" });
      expect(openedFile(root, opened.at(-1)!, PNG)).toBe(expected);
    }
    expect(new Set(opened.map((path) => dirname(path)))).toEqual(new Set([root]));
    expect(readdirSync(root)).toHaveLength(new Set(opened).size);
  });

  it("#1412: a system that never answers holds no place: the open says so, and the next one has its turn", async () => {
    const { data, host } = setUp();
    let never = true;
    const pictures = new OpenedPictures(
      join(data, "opened-pictures"),
      host,
      () => (never ? new Promise<string>(() => {}) : Promise.resolve("")),
      30,
    );
    const open = (name: string) => pictures.open({ name, data: buffer(PNG) });
    const waiting = Array.from({ length: MAX_WAITING_PICTURE_OPENS }, (_, each) =>
      open(`picture ${each}.png`),
    );
    expect(await Promise.all(waiting)).toMatchObject(
      waiting.map(() => ({ status: "failed", message: NO_ANSWER })),
    );
    never = false;
    expect(await open("next.png")).toMatchObject({ status: "opened" });
  });

  it("#1385: a system refusal says the picture was saved and keeps system details private", async () => {
    const { pictures } = setUp({
      answer: "No application knows how to open /private/harbour.png.",
    });
    expect(await pictures.open({ name: "harbour.png", data: buffer(PNG) })).toMatchObject({
      status: "failed",
      message: NO_APP,
      saved: { downloads: true },
    });
  });

  it("#7146: a failed save suggests what to do without showing a path or a system code", async () => {
    for (const code of ["ENOSPC", "EDQUOT", "EACCES", "EROFS", "EIO"]) {
      const { root, pictures, opened } = setUp({
        choose: async () => {
          throw Object.assign(new Error(`${code}: /private/harbour.png`), { code });
        },
      });
      rmSync(root, { recursive: true });
      const answer = await pictures.open({ name: "harbour.png", data: buffer(PNG) });
      expect(answer).toEqual({
        status: "failed",
        message: code === "ENOSPC" || code === "EDQUOT" ? NO_ROOM : NOT_WRITTEN,
      });
      expect(opened).toEqual([]);
    }
    expect([NO_ROOM, NOT_WRITTEN, NO_APP].join(" ")).not.toMatch(/\bE[A-Z]+\b|\//);
  });
});
