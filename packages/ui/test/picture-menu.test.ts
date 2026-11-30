// #1385: a picture's menu saves and opens it under its own name with the extension of the type
// its bytes really are, from the `data:` address it was drawn from; bytes that are no picture
// drawn give nothing to copy, save or open.
import { toBase64 } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { pictureBytes, pictureFileName } from "../src/PictureViewer.tsx";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const address = (type: string, bytes: Uint8Array) => `data:${type};base64,${toBase64(bytes)}`;

describe("a picture's menu", () => {
  it("#1385: the type is the bytes', not the one the address names", () => {
    expect(pictureBytes(address("image/png", PNG))).toEqual({ bytes: PNG, type: "image/png" });
    expect(pictureBytes(address("image/png", JPEG))).toEqual({ bytes: JPEG, type: "image/jpeg" });
    expect(pictureBytes(address("image/png", new TextEncoder().encode("<svg/>")))).toBeNull();
    expect(pictureBytes("https://gateway.example/picture.png")).toBeNull();
  });

  it("#1385: the name is the picture's own, with the extension of its real type; a bot's is picture", () => {
    expect(pictureFileName("calendar.png", "image/png")).toBe("calendar.png");
    expect(pictureFileName("calendar.png", "image/jpeg")).toBe("calendar.jpg");
    expect(pictureFileName("scan", "image/webp")).toBe("scan.webp");
    expect(pictureFileName(null, "image/gif")).toBe("picture.gif");
    expect(pictureFileName(".png", "image/png")).toBe("picture.png");
  });
});
