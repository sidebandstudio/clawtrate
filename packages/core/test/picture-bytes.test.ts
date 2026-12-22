import { expect, it, vi } from "vitest";
import { fromBase64, toBase64 } from "../src/bytes.ts";
import { MAX_PICTURE_BYTES, ownPictureRead } from "../src/pictures.ts";
import { solidPng } from "./sent-attachments-rows.ts";

async function withoutNativeBase64() {
  class PortableBytes extends Uint8Array {}
  Object.defineProperty(PortableBytes.prototype, "toBase64", { value: undefined });
  Object.defineProperty(PortableBytes, "fromBase64", { value: undefined });
  vi.stubGlobal("Uint8Array", PortableBytes);
  vi.resetModules();
  try {
    return await import("../src/bytes.ts");
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
}

it("#4003: file bytes keep the same padding and line break rules with and without native base64", async () => {
  const bytes = Uint8Array.of(1, 251, 255, 239, 2);
  for (const codec of [{ fromBase64, toBase64 }, await withoutNativeBase64()]) {
    for (const [size, text] of ["", "+w==", "+/8=", "+//v"].entries()) {
      const slice = bytes.subarray(1, 1 + size);
      expect(codec.toBase64(slice)).toBe(text);
      expect(codec.fromBase64(text)).toEqual(slice);
    }
    expect(codec.fromBase64("+/\r\n/v")).toEqual(bytes.subarray(1, 4));
    for (const bad of ["+w", "+/8", "+===", "AA=A", "AA==AA==", "-__v", "   \t", "AA\f ", "AÁAA"])
      expect(codec.fromBase64(bad), bad).toBeNull();
  }
});

it("#4003: a chat picture passes its bytes straight to the transfer after checking the type and size", () => {
  const png = solidPng(4, 3, [20, 82, 114]);
  const start = vi.fn((bytes: Uint8Array) => ({ id: null, chunks: 1, data: toBase64(bytes) }));
  const read = (content: string | Uint8Array, mimeType = "image/png") =>
    ownPictureRead({ mimeType, content }, start);
  expect(read(png)).toEqual(read(toBase64(png)));
  expect(start.mock.calls[0]![0]).toBe(png);
  const large = new Uint8Array(MAX_PICTURE_BYTES + 1);
  large.set(png);
  expect(read(large).status).toBe("not-a-picture");
  expect(read(png, "image/gif").status).toBe("not-a-picture");
  expect(read("bad!").status).toBe("not-a-picture");
  expect(start).toHaveBeenCalledTimes(2);
});
