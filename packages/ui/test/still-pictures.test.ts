// A GIF or WebP of one frame is a still picture (#3411): its own frames decide, never its name or
// the type it claims. The files are the visual checks' own, made in visual/assets/moving/make.sh.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { inspectPicture, readPicture, UNREADABLE } from "../src/appearance/designer/picture.ts";
import { fileFrames, pictureFrames, READ_WINDOW } from "../src/appearance/moving.ts";
import { readMoving } from "../src/appearance/moving-read.ts";
import { RENDER_ERROR, photoFile } from "../src/appearance/wallpaper.ts";

const media = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../visual/assets/moving/${name}`, import.meta.url)));
const buffer = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

describe("#3411: a GIF's or WebP's frames, counted from the file", () => {
  it("#3411: counts one for a still, every frame for an animated one, and stops where asked", () => {
    expect(pictureFrames(media("still.gif"), "gif")).toBe(1);
    expect(pictureFrames(media("still.webp"), "webp")).toBe(1);
    expect(pictureFrames(media("loop.gif"), "gif")).toBe(40);
    expect(pictureFrames(media("loop.webp"), "webp")).toBe(40);
    expect(pictureFrames(media("many.gif"), "gif")).toBe(310);
    expect(pictureFrames(media("loop.gif"), "gif", 2)).toBe(2);
    expect(pictureFrames(media("loop.webp"), "webp", 2)).toBe(2);
  });

  it("#3411: counts none in a header with no frame after it, and what is there in a file cut short", () => {
    const header = Uint8Array.from([...Buffer.from("GIF89a"), ...new Array(64).fill(0)]);
    expect(pictureFrames(header, "gif")).toBe(0);
    const loop = media("loop.gif");
    expect(pictureFrames(loop.subarray(0, Math.floor(loop.length / 2)), "gif")).toBeGreaterThan(1);
    expect(pictureFrames(media("still.gif").subarray(0, 12), "gif")).toBe(0);
  });

  it("#3411: reads an extended WebP by its frames: animated with one frame is still", () => {
    const loop = media("loop.webp");
    // The extended header, then the first frame chunk alone: one frame, though marked animated.
    const view = new DataView(loop.buffer, loop.byteOffset);
    let at = 30;
    while (String.fromCharCode(...loop.subarray(at, at + 4)) !== "ANMF")
      at += 8 + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) % 2);
    const size = view.getUint32(at + 4, true);
    const one = loop.slice(0, at + 8 + size + (size % 2));
    expect(one[20]! & 0x02).toBe(2);
    expect(pictureFrames(one, "webp")).toBe(1);
  });
});

describe("#3411: which reader a GIF or WebP goes to", () => {
  const file = (name: string, type: string) => new Blob([buffer(media(name))], { type });

  it("#3411: a still one goes to the still reader, whatever type it claims", async () => {
    for (const type of ["image/gif", "image/webp", "image/png", "image/jpeg", "video/mp4", ""]) {
      expect(await readMoving(file("still.gif", type))).toBeNull();
      expect(await readMoving(file("still.webp", type))).toBeNull();
    }
  });

  it("#3411: an animated one is read as moving, whatever type it claims", async () => {
    // Only a page has the decoder: getting as far as asking for it is taking the moving path.
    for (const name of ["loop.gif", "loop.webp"])
      for (const type of ["image/png", "image/jpeg", ""])
        await expect(readMoving(file(name, type))).rejects.toThrow(RENDER_ERROR);
  });

  it("#3411: a still one past the moving picture's 8 MB is a still, held to the still picture's limits", async () => {
    const still = media("still.gif");
    // Bytes after a GIF's trailer are not part of it: still one frame, now over 8 MB.
    const large = new Blob([buffer(still), new Uint8Array(8 * 1024 * 1024)], { type: "image/gif" });
    expect(await readMoving(large)).toBeNull();
    const over = new Blob([buffer(still), new Uint8Array(12 * 1024 * 1024)], { type: "image/gif" });
    expect(await readMoving(over)).toBeNull();
    await expect(readPicture(over, () => null)).rejects.toThrow("Choose an image under 12 MB.");
  });
});

describe("#3411: the still reader takes a GIF or WebP of one frame", () => {
  it("#3411: by its bytes, whatever type it claims, with its size from its header", () => {
    for (const type of ["image/gif", "image/png", "image/jpeg", ""])
      expect(inspectPicture(buffer(media("still.gif")), type)).toBe("image/gif");
    for (const type of ["image/webp", "image/png", ""])
      expect(inspectPicture(buffer(media("still.webp")), type)).toBe("image/webp");
  });

  it("#3411: never a moving one, a header with no frame, or one too large to decode", () => {
    for (const name of ["loop.gif", "loop.webp"])
      expect(() => inspectPicture(buffer(media(name)), "image/png")).toThrow(UNREADABLE);
    const header = Uint8Array.from([...Buffer.from("GIF89a"), ...new Array(64).fill(0)]);
    expect(() => inspectPicture(buffer(header), "image/gif")).toThrow(UNREADABLE);
    const wide = media("still.gif").slice();
    wide[6] = 0xff;
    wide[7] = 0x7f;
    expect(() => inspectPicture(buffer(wide), "image/gif")).toThrow(
      "Choose a smaller image, up to 32 megapixels.",
    );
  });

  it("#3411: a theme file's photo may be a still GIF or WebP, read by its bytes", () => {
    for (const [name, type] of [
      ["still.gif", "image/gif"],
      ["still.webp", "image/webp"],
    ] as const) {
      const photo = `data:${type};base64,${Buffer.from(media(name)).toString("base64")}`;
      expect(photoFile(photo).type).toBe(type);
    }
    expect(() => photoFile("data:image/bmp;base64,AAAA")).toThrow(UNREADABLE);
  });
});

describe("#3411: a file's frames are counted without reading it whole", () => {
  const read = Blob.prototype.arrayBuffer;
  afterEach(() => {
    Blob.prototype.arrayBuffer = read;
  });
  /** The size of every read of a file's bytes from here on. */
  const reads = () => {
    const sizes: number[] = [];
    Blob.prototype.arrayBuffer = function (this: Blob) {
      sizes.push(this.size);
      return read.call(this);
    };
    return sizes;
  };
  /** `name` with bytes after its end, `total` bytes in all, as the type it claims. */
  const padded = (name: string, total: number, type: string) => {
    const bytes = media(name);
    return new Blob([buffer(bytes), new Uint8Array(total - bytes.length)], { type });
  };
  const LARGE = 13 * 1024 * 1024;

  it("#3411: counts the same frames from a file a window at a time as from its bytes", async () => {
    for (const [name, kind] of [
      ["still.gif", "gif"],
      ["still.webp", "webp"],
      ["loop.gif", "gif"],
      ["loop.webp", "webp"],
      ["many.gif", "gif"],
    ] as const) {
      const file = new Blob([buffer(media(name))]);
      expect(await fileFrames(file, kind)).toBe(pictureFrames(media(name), kind));
      expect(await fileFrames(file, kind, 2)).toBe(pictureFrames(media(name), kind, 2));
    }
  });

  it("#3411: reads an oversized still or animated file a window at a time, only as far as it needs", async () => {
    for (const [name, type] of [
      ["still.gif", "image/gif"],
      ["still.webp", "image/webp"],
      ["loop.gif", "image/gif"],
      ["loop.webp", "image/webp"],
    ] as const) {
      const sizes = reads();
      const moving = readMoving(padded(name, LARGE, type));
      // A still one goes to the still reader; an animated one is read as moving, and only a page
      // has its decoder.
      if (name.startsWith("still")) expect(await moving).toBeNull();
      else await expect(moving).rejects.toThrow(RENDER_ERROR);
      expect(Math.max(...sizes), name).toBeLessThanOrEqual(READ_WINDOW);
      expect(
        sizes.reduce((sum, each) => sum + each, 0),
        name,
      ).toBeLessThanOrEqual(2 * READ_WINDOW + 16);
    }
  });

  it("#3411: stops at the frame that settles it, before that frame's image data", async () => {
    // A GIF's second image starts at byte 28, and 13 MB of its image data follows it.
    const head = Uint8Array.from([
      ...Buffer.from("GIF89a"),
      ...[1, 0, 1, 0, 0, 0, 0],
      ...[0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 0x01, 0],
      ...[0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2],
    ]);
    expect(head[28]).toBe(0x2c);
    const block = new Uint8Array(256).fill(1);
    block[0] = 255;
    const data = new Uint8Array(Math.ceil(LARGE / 256) * 256);
    for (let at = 0; at < data.length; at += 256) data.set(block, at);
    const gif = new Blob([head, data, Uint8Array.from([0, 0x3b])]);
    const sizes = reads();
    expect(await fileFrames(gif, "gif", 2)).toBe(2);
    expect(sizes).toEqual([READ_WINDOW]);
    // Counting every frame still walks past it to the trailer.
    expect(await fileFrames(gif, "gif")).toBe(2);
  });

  it("#3411: stops a WebP's walk at the end its own header gives", () => {
    const loop = media("loop.webp");
    const after = new Uint8Array(loop.length + 64);
    after.set(loop);
    // Chunks after the end, named as frames: never counted.
    for (let at = loop.length; at + 8 <= after.length; at += 8) after.set(Buffer.from("ANMF"), at);
    expect(pictureFrames(after, "webp")).toBe(pictureFrames(loop, "webp"));
  });
});
