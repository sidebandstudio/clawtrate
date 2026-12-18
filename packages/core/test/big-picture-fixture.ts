// Pictures larger than the host hands a viewer whole (5 MiB), made here byte for byte: a PNG of a
// sun over green hills whose size is exactly what is asked. Its pixels are stored, not compressed,
// so its size follows from its width and height alone, and a comment chunk makes up the rest. The
// same bytes on every run, in the fixture's page, in a spec and in a unit test.

/** 5.5 MiB, 6.1 MiB and 30 MiB, the sizes the checks send. */
export const BIG_PICTURE_SIZES = {
  small: Math.round(5.5 * 1024 * 1024),
  large: Math.round(6.1 * 1024 * 1024),
  huge: 30 * 1024 * 1024,
} as const;

/** Each picture's width: wider than the copy a viewer draws, so the copy is smaller. */
const WIDTHS: Record<keyof typeof BIG_PICTURE_SIZES, number> = {
  small: 2400,
  large: 2600,
  huge: 6000,
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let at = 0; at < bytes.length; at += 4096) {
    const end = Math.min(bytes.length, at + 4096);
    for (let i = at; i < end; i += 1) {
      a += bytes[i]!;
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

const STORED_BLOCK = 65_535;
/** The bytes a zlib stream of `raw` bytes takes when every block is stored. */
const zlibSize = (raw: number) => 2 + raw + 5 * Math.max(1, Math.ceil(raw / STORED_BLOCK)) + 4;
/** Signature, IHDR, IDAT's frame, a comment chunk's frame and its keyword, IEND. */
const FRAME = 8 + 25 + 12 + (12 + 8) + 12;

/** The picture's rows, each a filter byte (none) and its pixels, as RGB. */
function pixels(width: number, height: number): Uint8Array {
  const raw = new Uint8Array(height * (1 + width * 3));
  const sun = { x: width * 0.72, y: height * 0.3, r: height * 0.16 };
  // Each column's two hills, worked out once.
  const nears = Float64Array.from(
    { length: width },
    (_, x) => height * (0.72 + 0.07 * Math.sin((x / width) * Math.PI * 3)),
  );
  const fars = Float64Array.from(
    { length: width },
    (_, x) => height * (0.6 + 0.05 * Math.sin((x / width) * Math.PI * 2 + 1.3)),
  );
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 3);
    const sky = y / height;
    for (let x = 0; x < width; x += 1) {
      const at = row + 1 + x * 3;
      const near = nears[x]!;
      const far = fars[x]!;
      let rgb: [number, number, number];
      if (y > near) rgb = [46, 125 + ((x >> 4) % 2) * 6, 64];
      else if (y > far) rgb = [86, 160, 92];
      else if ((x - sun.x) ** 2 + (y - sun.y) ** 2 < sun.r ** 2) rgb = [250, 204, 72];
      else rgb = [Math.round(120 + 90 * sky), Math.round(170 + 60 * sky), 235];
      raw[at] = rgb[0];
      raw[at + 1] = rgb[1];
      raw[at + 2] = rgb[2];
    }
  }
  return raw;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const made = new Map<string, Uint8Array>();

/** A PNG of exactly `BIG_PICTURE_SIZES[which]` bytes; made once, then the same bytes again. */
export function bigPicture(which: keyof typeof BIG_PICTURE_SIZES): Uint8Array {
  const known = made.get(which);
  if (known) return known;
  const target = BIG_PICTURE_SIZES[which];
  const width = WIDTHS[which];
  // The tallest picture of this width that leaves room for the comment chunk.
  let height = Math.floor((target - FRAME) / (1 + width * 3));
  while (FRAME + zlibSize(height * (1 + width * 3)) > target) height -= 1;
  const raw = pixels(width, height);
  const zlib = new Uint8Array(zlibSize(raw.length));
  zlib[0] = 0x78;
  zlib[1] = 0x01;
  let at = 2;
  for (let from = 0; from < raw.length; from += STORED_BLOCK) {
    const length = Math.min(STORED_BLOCK, raw.length - from);
    zlib[at] = from + length >= raw.length ? 1 : 0;
    zlib[at + 1] = length & 0xff;
    zlib[at + 2] = length >> 8;
    zlib[at + 3] = ~length & 0xff;
    zlib[at + 4] = (~length >> 8) & 0xff;
    zlib.set(raw.subarray(from, from + length), at + 5);
    at += 5 + length;
  }
  new DataView(zlib.buffer).setUint32(at, adler32(raw));
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const keyword = "Comment\0";
  const comment = new Uint8Array(keyword.length + (target - FRAME - zlib.length));
  for (let i = 0; i < comment.length; i += 1)
    comment[i] = i < keyword.length ? keyword.charCodeAt(i) : 0x20;
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("tEXt", comment),
    chunk("IDAT", zlib),
    chunk("IEND", new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  if (png.length !== target) throw new Error(`made ${png.length} bytes, not ${target}`);
  made.set(which, png);
  return png;
}
