// Made-up headers of the picture kinds the engine recognises: the bytes that say a size, and a few
// more. No picture here decodes.
import { MAX_PICTURE_SIDE } from "../src/files.ts";

const u16 = (value: number, little: boolean) => {
  const bytes = Buffer.alloc(2);
  if (little) bytes.writeUInt16LE(value);
  else bytes.writeUInt16BE(value);
  return bytes;
};
const u24 = (value: number) => Buffer.from([value & 0xff, (value >> 8) & 0xff, value >> 16]);
const webp = (chunk: string, body: Buffer) =>
  Buffer.concat([
    Buffer.from("RIFF"),
    Buffer.alloc(4),
    Buffer.from(`WEBP${chunk}`),
    Buffer.alloc(4),
    body,
  ]);

/** A header of `kind`, `width` by `height` pixels. */
export const HEADERS = {
  png: (width: number, height: number) => {
    const size = Buffer.alloc(8);
    size.writeUInt32BE(width);
    size.writeUInt32BE(height, 4);
    const start = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    return Buffer.concat([
      start,
      Buffer.from("IHDR"),
      size,
      Buffer.from([8, 6, 0, 0, 0, 1, 2, 3, 4]),
    ]);
  },
  gif: (width: number, height: number) =>
    Buffer.concat([
      Buffer.from("GIF89a"),
      u16(width, true),
      u16(height, true),
      Buffer.from([0, 0, 0]),
    ]),
  jpeg: (width: number, height: number) =>
    Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]),
      Buffer.from("JFIF\0"),
      Buffer.from([1, 1, 0, 0, 1, 0, 1, 0, 0]),
      Buffer.from([0xff, 0xc0, 0, 17, 8]),
      u16(height, false),
      u16(width, false),
      Buffer.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]),
    ]),
  "webp-vp8x": (width: number, height: number) =>
    webp("VP8X", Buffer.concat([Buffer.alloc(4), u24(width - 1), u24(height - 1)])),
  "webp-vp8l": (width: number, height: number) => {
    const bits = Buffer.alloc(4);
    bits.writeUInt32LE((width - 1) | ((height - 1) << 14));
    return webp("VP8L", Buffer.concat([Buffer.from([0x2f]), bits, Buffer.alloc(5)]));
  },
  "webp-vp8": (width: number, height: number) =>
    webp(
      "VP8 ",
      Buffer.concat([
        Buffer.from([0, 0, 0, 0x9d, 0x01, 0x2a]),
        u16(width, true),
        u16(height, true),
      ]),
    ),
} as const;

export const TYPES: Record<keyof typeof HEADERS, string> = {
  png: "image/png",
  gif: "image/gif",
  jpeg: "image/jpeg",
  "webp-vp8x": "image/webp",
  "webp-vp8l": "image/webp",
  "webp-vp8": "image/webp",
};

/**
 * Of each kind: one inside the limit, one a pixel past it (wide for some kinds, tall for the
 * others), and one whose header is cut before its size.
 */
export function pictureCases(): {
  name: string;
  mimeType: string;
  bytes: Buffer;
  picture: boolean;
}[] {
  const past = MAX_PICTURE_SIDE + 1;
  return Object.entries(HEADERS).flatMap(([kind, header], n) => {
    const mimeType = TYPES[kind as keyof typeof HEADERS];
    const whole = header(640, 480);
    return [
      { name: `inside.${kind}`, mimeType, bytes: whole, picture: true },
      {
        name: `past.${kind}`,
        mimeType,
        bytes: n % 2 === 0 ? header(past, 10) : header(10, past),
        picture: false,
      },
      { name: `cut.${kind}`, mimeType, bytes: whole.subarray(0, 8), picture: false },
    ];
  });
}
