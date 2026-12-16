import { describe, expect, it } from "vitest";
import {
  fitReferences,
  inspectPicture,
  readPicture,
  UNREADABLE,
} from "../src/appearance/designer/picture.ts";

const png = () =>
  Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  ).buffer;
describe("the picture Studio reads", () => {
  it("requires the right type, complete PNG chunks, a still picture and a readable frame header", () => {
    expect(inspectPicture(png(), "")).toBe("image/png");
    for (const type of ["image/jpeg", "image/gif", "image/svg+xml"])
      expect(() => inspectPicture(png(), type)).toThrow(UNREADABLE);
    expect(() => inspectPicture(png().slice(0, -1), "image/png")).toThrow(UNREADABLE);
    const motion = png();
    new DataView(motion).setUint32(37, 0x6163544c);
    expect(() => inspectPicture(motion, "image/png")).toThrow("Choose a still PNG or JPEG.");
    const jpeg = Uint8Array.of(255, 216, 255, 224, 0, 2, 255, 194, 0, 8, 8, 0, 12, 0, 12, 1);
    expect(inspectPicture(jpeg.buffer, "")).toBe("image/jpeg");
    expect(() => inspectPicture(jpeg.buffer.slice(0, -1), "image/jpeg")).toThrow(UNREADABLE);
    new DataView(jpeg.buffer).setUint16(11, 16385);
    expect(() => inspectPicture(jpeg.buffer, "image/jpeg")).toThrow(
      "Choose a smaller image, up to 32 megapixels.",
    );
  });
  it("bounds each edge and the total pixel count before decoding", () => {
    for (const [width, height] of [
      [0, 1],
      [1, 0],
      [16385, 1],
      [1, 16385],
      [8000, 4001],
    ] as const) {
      const image = png(),
        view = new DataView(image);
      view.setUint32(16, width);
      view.setUint32(20, height);
      expect(() => inspectPicture(image, "image/png")).toThrow(
        "Choose a smaller image, up to 32 megapixels.",
      );
    }
    const max = png();
    new DataView(max).setUint32(16, 8000);
    new DataView(max).setUint32(20, 4000);
    expect(inspectPicture(max, "image/png")).toBe("image/png");
  });
  it("checks the file size and batch limit before loading anything", async () => {
    const sizes = { size: 12 * 1024 * 1024 + 1 } as File;
    await expect(readPicture(sizes, () => null)).rejects.toThrow("Choose an image under 12 MB.");
    const retained = [{ preview: "full", wire: "small" }];
    await expect(fitReferences(retained, [sizes, sizes, sizes, sizes])).rejects.toThrow(
      "Use up to four pictures. Remove one to add another.",
    );
    expect(await fitReferences(retained, [])).toEqual([{ preview: "full", wire: "full" }]);
  });
});
