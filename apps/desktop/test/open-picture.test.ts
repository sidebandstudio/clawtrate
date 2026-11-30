// #1385: a picture opened in the default app is written by this process to a file of its own
// in a fresh folder of the app's temporary folder, with the extension of the type its bytes
// really are, under a name made from a safe form of its title; anything but a picture type a
// conversation draws is refused. The system's "open" is a stand-in that records the path:
// nothing is opened in another app.
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_OPENED_PICTURES,
  NOT_A_PICTURE,
  OpenedPictures,
  pictureFileName,
  TOO_LARGE,
} from "../src/main/open-picture.ts";
import { tempDir } from "../../../test/temp-dir.ts";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46];
const GIF = [...Buffer.from("GIF89a"), 1, 0, 1, 0];
const WEBP = [...Buffer.from("RIFF"), 20, 0, 0, 0, ...Buffer.from("WEBPVP8 ")];

const buffer = (bytes: number[] | Uint8Array) => new Uint8Array(bytes).buffer as ArrayBuffer;

function setUp(answer = "") {
  const root = join(tempDir("clawtrate-open-picture-"), "opened");
  const opened: string[] = [];
  const pictures = new OpenedPictures(root, { mkdir, mkdtemp, writeFile, rm, rmSync }, (path) => {
    opened.push(path);
    return Promise.resolve(answer);
  });
  return { root, opened, pictures };
}

/** The one file opened: inside a folder of its own directly under `root`, with exactly `bytes`. */
function openedFile(root: string, path: string, bytes: number[]) {
  expect(dirname(dirname(path))).toBe(root);
  expect(readdirSync(dirname(path))).toEqual([basename(path)]);
  expect([...readFileSync(path)]).toEqual(bytes);
  return basename(path);
}

describe("a picture opened in the default app", () => {
  it("#1385: takes the extension of the type its bytes really are, never the name's", async () => {
    const { root, opened, pictures } = setUp();
    for (const [name, bytes, expected] of [
      ["harbour.png", PNG, "harbour.png"],
      ["photo.png", JPEG, "photo.jpg"],
      ["notes.txt", PNG, "notes.png"],
      ["loop", GIF, "loop.gif"],
      ["sketch.jpeg", WEBP, "sketch.webp"],
    ] as const) {
      expect(await pictures.open({ name, data: buffer(bytes) })).toEqual({ status: "opened" });
      expect(openedFile(root, opened.at(-1)!, [...bytes])).toBe(expected);
    }
    expect(opened).toHaveLength(5);
  });

  it("#1385: bytes that are no picture drawn are refused, whatever they are named, and nothing is written or opened", async () => {
    const { root, opened, pictures } = setUp();
    for (const [name, bytes] of [
      ["harbour.png", [...Buffer.from("#!/bin/sh\necho hi\n")]],
      ["drawing.svg", [...Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")]],
      ["empty.png", []],
      ["short.png", PNG.slice(0, 4)],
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
    expect(await pictures.open({ name: "large.png", data: large.buffer })).toEqual({
      status: "failed",
      message: TOO_LARGE,
    });
    expect(opened).toEqual([]);
    expect(existsSync(root)).toBe(false);
  });

  it("#1385: the file stays inside the app's temporary folder whatever the title holds", async () => {
    const { root, opened, pictures } = setUp();
    const long = `${"a".repeat(300)}.png`;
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
      [long, `${"a".repeat(64)}.png`],
      [42, "picture.png"],
    ] as const) {
      expect(await pictures.open({ name, data: buffer(PNG) })).toEqual({ status: "opened" });
      expect(openedFile(root, opened.at(-1)!, PNG)).toBe(expected);
    }
    // Every file is in its own folder, each directly under the app's.
    expect(new Set(opened.map((path) => dirname(path))).size).toBe(opened.length);
    expect(readdirSync(root)).toHaveLength(opened.length);
  });

  it("#1385: a long title made of characters outside one code unit is cut between characters", () => {
    expect(pictureFileName(`${"𝒜".repeat(70)}.png`, "image/png")).toBe(`${"𝒜".repeat(64)}.png`);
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
    const { pictures } = setUp("No application knows how to open this file.");
    expect(await pictures.open({ name: "harbour.png", data: buffer(PNG) })).toEqual({
      status: "failed",
      message: "No application knows how to open this file.",
    });
  });
});
