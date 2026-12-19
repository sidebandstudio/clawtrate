import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fitReferences,
  inspectPicture,
  normalizeArtwork,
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

describe("picture decoding", () => {
  afterEach(() => vi.unstubAllGlobals());

  const file = () => new File([png()], "sky.png", { type: "image/png" });
  it("rejects unreadable pixels and checks the decoded size too", async () => {
    const close = vi.fn();
    vi.stubGlobal(
      "createImageBitmap",
      vi
        .fn()
        .mockRejectedValueOnce(new Error("decoder failure"))
        .mockResolvedValueOnce({ width: 8001, height: 4000, close }),
    );
    await expect(readPicture(file(), () => null)).rejects.toThrow(
      "Choose a readable PNG or JPEG image.",
    );
    await expect(readPicture(file(), () => null)).rejects.toThrow(
      "Choose a smaller image, up to 32 megapixels.",
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it("explains a missing drawing surface or a preview still too large after shrinking", async () => {
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", async () => ({ width: 1200, height: 600, close }));
    const drawImage = vi.fn();
    const getContext = vi.fn().mockReturnValueOnce(null).mockReturnValue({ drawImage });
    const large = "data:image/png;base64," + "a".repeat(960 * 1024);
    vi.stubGlobal("document", { createElement: () => ({ getContext, toDataURL: () => large }) });
    await expect(fitReferences([], [file()])).rejects.toThrow(
      "Couldn’t read the image on this device.",
    );
    await expect(fitReferences([], [file()])).rejects.toThrow("Choose a smaller photo.");
    expect(drawImage.mock.calls[0]!.slice(1)).toEqual([0, 0, 960, 480]);
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe("the artwork Studio keeps", () => {
  afterEach(() => vi.unstubAllGlobals());
  const image = png();
  const dimensions = new DataView(image);
  dimensions.setUint32(16, 1536);
  dimensions.setUint32(20, 1024);
  const answer = {
    route: "chatgpt",
    model: "gpt-image",
    photo: "data:image/png;base64," + Buffer.from(image).toString("base64"),
  };

  it("tries lower JPEG quality at the original resolution before shrinking a large illustration", async () => {
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", async () => ({ width: 1536, height: 1024, close }));
    const drawImage = vi.fn();
    const toDataURL = vi.fn(
      (format: string, quality: number) =>
        "data:image/jpeg;base64," +
        (quality === 0.42 && format === "image/jpeg" ? "AAAA" : "x".repeat(880000)),
    );
    vi.stubGlobal("document", {
      createElement: () => ({ getContext: () => ({ drawImage, fillRect: vi.fn() }), toDataURL }),
    });
    await expect(normalizeArtwork(answer)).resolves.toBe("data:image/jpeg;base64,AAAA");
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(drawImage.mock.calls[0]!.slice(1)).toEqual([0, 0, 1536, 1024]);
    expect(toDataURL.mock.calls.map(([, quality]) => quality)).toEqual([
      0.92, 0.88, 0.83, 0.77, 0.7, 0.6, 0.5, 0.42,
    ]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("checks the route, response size, MIME type and decoded size before painting", async () => {
    const close = vi.fn();
    const decode = vi.fn(async () => ({ width: 1024, height: 1536, close }));
    vi.stubGlobal("createImageBitmap", decode);
    for (const patch of [
      { route: "other" },
      { model: "other" },
      { other: "é".repeat(1600000) },
      { photo: "https://example.invalid/" },
      { photo: answer.photo.replace("png", "jpeg") },
    ])
      await expect(normalizeArtwork({ ...answer, ...patch })).rejects.toThrow(UNREADABLE);
    expect(decode).not.toHaveBeenCalled();
    await expect(normalizeArtwork(answer)).rejects.toThrow(UNREADABLE);
    expect(close).toHaveBeenCalledOnce();
  });
});
