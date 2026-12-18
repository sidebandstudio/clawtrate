// A picture larger than the host hands a viewer whole (5 MiB): drawn from a reduced copy up to the
// most a person can send, read a piece at a time, and never decoded past the sizes its header says.
import { describe, expect, it } from "vitest";
import { bigPicture } from "./big-picture-fixture.ts";
import {
  isReducedPictureArea,
  MAX_REDUCED_PICTURE_PIXELS,
  isDrawnPictureSize,
  isReducedPictureSize,
  MAX_PICTURE_BYTES,
  MAX_REDUCED_PICTURE_BYTES,
  parseBridgeCommand,
  pictureDimensions,
} from "../src/index.ts";

describe("a picture over what a viewer is handed whole", () => {
  it("#3358: is drawn up to the most a person can send, from a reduced copy past 5 MiB", () => {
    expect(isDrawnPictureSize("image/png", MAX_PICTURE_BYTES)).toBe(true);
    expect(isReducedPictureSize(MAX_PICTURE_BYTES)).toBe(false);
    expect(isReducedPictureSize(MAX_PICTURE_BYTES + 1)).toBe(true);
    expect(isDrawnPictureSize("image/png", MAX_REDUCED_PICTURE_BYTES)).toBe(true);
    expect(isDrawnPictureSize("image/png", MAX_REDUCED_PICTURE_BYTES + 1)).toBe(false);
    expect(isDrawnPictureSize("image/png", null)).toBe(true);
    expect(isDrawnPictureSize("image/svg+xml", 10)).toBe(false);
  });

  it("#3358: says its width and height from its header, for each type drawn, and nothing for a cut one", () => {
    expect(pictureDimensions("image/png", bigPicture("large"))).toEqual({
      width: 2600,
      height: 819,
    });
    expect(pictureDimensions("image/png", bigPicture("small"))).toEqual({
      width: 2400,
      height: 800,
    });
    const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x10, 0x00, 0x08, 0x00]);
    expect(pictureDimensions("image/gif", gif)).toEqual({ width: 16, height: 8 });
    // A JPEG: start, an APP0 segment of 16 bytes, then its frame, 300 tall and 400 wide.
    const jpeg = Uint8Array.from([
      0xff,
      0xd8,
      0xff,
      0xe0,
      0x00,
      0x10,
      ...new Array(14).fill(0),
      0xff,
      0xc0,
      0x00,
      0x11,
      0x08,
      0x01,
      0x2c,
      0x01,
      0x90,
    ]);
    expect(pictureDimensions("image/jpeg", jpeg)).toEqual({ width: 400, height: 300 });
    // A lossless WebP of 3000 × 2000.
    const webp = new Uint8Array(30);
    webp.set([
      ...[0x52, 0x49, 0x46, 0x46],
      0,
      0,
      0,
      0,
      ...[0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c],
    ]);
    webp[20] = 0x2f;
    new DataView(webp.buffer).setUint32(21, (2999 & 0x3fff) | ((1999 & 0x3fff) << 14), true);
    expect(pictureDimensions("image/webp", webp)).toEqual({ width: 3000, height: 2000 });
    expect(pictureDimensions("image/png", bigPicture("large").subarray(0, 20))).toBeUndefined();
    expect(pictureDimensions("image/bmp", bigPicture("large"))).toBeUndefined();
  });

  it("#3358: takes the next piece's offset on a picture read, and refuses one that isn't a size", () => {
    const sent = { type: "readSentPicture", key: "task-1", messageKey: "m-1", index: 0 };
    expect(parseBridgeCommand({ ...sent, offset: 1_048_576 })).toMatchObject({ offset: 1_048_576 });
    expect(parseBridgeCommand(sent)).not.toHaveProperty("offset");
    const chat = { type: "readChatPicture", key: "task-1", artifactId: "f-1" };
    expect(parseBridgeCommand({ ...chat, offset: 3 })).toMatchObject({ offset: 3 });
    for (const offset of [-1, 1.5, "3", MAX_REDUCED_PICTURE_BYTES + 1])
      expect(() => parseBridgeCommand({ ...sent, offset })).toThrow("invalid picture offset");
  });

  it("#3358: is reduced up to 100 megapixels, and past that is never decoded", () => {
    expect(MAX_REDUCED_PICTURE_PIXELS).toBe(100_000_000);
    expect(isReducedPictureArea({ width: 10_000, height: 10_000 })).toBe(true);
    expect(isReducedPictureArea({ width: 10_000, height: 10_001 })).toBe(false);
    expect(isReducedPictureArea({ width: 100_000_000, height: 1 })).toBe(true);
    expect(isReducedPictureArea({ width: 100_000_001, height: 1 })).toBe(false);
    expect(isReducedPictureArea({ width: 0, height: 10 })).toBe(false);
    expect(isReducedPictureArea(undefined)).toBe(false);
  });
});
