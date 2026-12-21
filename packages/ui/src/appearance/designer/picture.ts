import type { MovingRead } from "../moving-read.ts";
import { movingKindOf, pictureFrames } from "../moving.ts";
import { ASK_IMAGE_CHARS, ASK_IMAGE_COUNT } from "@clawtrate/core";

export const LIMIT_LINE = "Use up to four pictures. Remove one to add another.";
export const UNREADABLE = "Choose a readable PNG or JPEG image.";
const DEVICE_ERROR = "Couldn’t read the image on this device.";
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const PNG = "data:image/png;base64,";

function checkPixels(width: number, height: number, maxPixels: number) {
  if (maxPixels < 32_000_000 && width * height > maxPixels) throw new Error(UNREADABLE);
  if (!width || !height || width > 16384 || height > 16384 || width * height > 32_000_000)
    throw new Error("Choose a smaller image, up to 32 megapixels.");
}

/** A still GIF's or WebP's width and height, from its header; null when it has none to read. */
function stillSize(bytes: Uint8Array, kind: "gif" | "webp"): [number, number] | null {
  const word = (at: number) => bytes[at]! | (bytes[at + 1]! << 8);
  if (kind === "gif") return bytes.length >= 10 ? [word(6), word(8)] : null;
  if (bytes.length < 30) return null;
  const chunk = String.fromCharCode(...bytes.subarray(12, 16));
  if (chunk === "VP8X")
    return [(word(24) | (bytes[26]! << 16)) + 1, (word(27) | (bytes[29]! << 16)) + 1];
  if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a)
    return [word(26) & 0x3fff, word(28) & 0x3fff];
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const bits = (word(21) | (word(23) << 16)) >>> 0;
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  return null;
}

/** Check dimensions before asking the device to allocate a bitmap. */
export function inspectPicture(bytes: ArrayBuffer, mime: string, maxPixels = 32_000_000) {
  const data = new DataView(bytes);
  const size = data.byteLength;
  if (!size) throw new Error(UNREADABLE);
  // A GIF or WebP is read by what its bytes are, whatever type it claims, and is a picture only
  // with one frame: a moving one is read as a moving wallpaper (`moving-read.ts`) or not at all.
  const all = new Uint8Array(bytes);
  const kind = movingKindOf(all.subarray(0, 16));
  if (kind === "gif" || kind === "webp") {
    const edges = pictureFrames(all, kind, 2) === 1 ? stillSize(all, kind) : null;
    if (!edges) throw new Error(UNREADABLE);
    checkPixels(edges[0], edges[1], maxPixels);
    return `image/${kind}`;
  }
  const type = mime || (data.getUint8(0) === 137 ? "image/png" : "image/jpeg");
  if (
    type === "image/png" &&
    size >= 57 &&
    data.getUint32(0) === 0x89504e47 &&
    data.getUint32(4) === 0x0d0a1a0a &&
    data.getUint32(8) === 13 &&
    data.getUint32(12) === 0x49484452
  ) {
    checkPixels(data.getUint32(16), data.getUint32(20), maxPixels);
    let pixels = false;
    for (let at = 8; at + 12 <= size;) {
      const length = data.getUint32(at);
      const chunk = data.getUint32(at + 4);
      if (chunk === 0x6163544c) throw new Error("Choose a still PNG or JPEG."); // acTL
      if (chunk === 0x49444154 && length) pixels = true; // IDAT
      at += length + 12;
      if (chunk === 0x49454e44) {
        // IEND
        if (pixels && !length && at === size) return type;
        break;
      }
    }
  }
  if (type === "image/jpeg" && size > 4 && data.getUint16(0) === 0xffd8) {
    for (let at = 2; at + 4 <= size;) {
      if (data.getUint8(at++) !== 255) break;
      while (at < size && data.getUint8(at) === 255) at++;
      if (at + 3 > size) break;
      const marker = data.getUint8(at++);
      const length = data.getUint16(at);
      if (marker === 0xda || length < 2 || at + length > size) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
        checkPixels(data.getUint16(at + 5), data.getUint16(at + 3), maxPixels);
        return type;
      }
      at += length;
    }
  }
  throw new Error(UNREADABLE);
}

/** Only the newly drawn pixels can leave this function. No file path, metadata or object URL. */
export async function readPicture<T>(
  file: Blob,
  encode: (picture: ImageBitmap) => T,
  maxPixels = 32_000_000,
): Promise<T> {
  if (file.size > MAX_FILE_BYTES) throw new Error("Choose an image under 12 MB.");
  const bytes = await file.arrayBuffer().catch(() => {
    throw new Error(UNREADABLE);
  });
  const type = inspectPicture(bytes, file.type, maxPixels);
  const picture = await createImageBitmap(new Blob([bytes], { type })).catch(() => {
    throw new Error(UNREADABLE);
  });
  try {
    checkPixels(picture.width, picture.height, maxPixels);
    return encode(picture);
  } finally {
    picture.close();
  }
}

export function drawPicture(picture: ImageBitmap, edge: number) {
  const scale = Math.min(1, edge / Math.max(picture.width, picture.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(scale * picture.width));
  canvas.height = Math.max(1, Math.round(scale * picture.height));
  const context = canvas.getContext("2d");
  if (!context) throw new Error(DEVICE_ERROR);
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function preview(picture: ImageBitmap, limit: number) {
  for (let edge = 960; edge > 164; edge = Math.floor(edge * 0.8)) {
    const canvas = drawPicture(picture, edge);
    const url = canvas.toDataURL("image/png");
    canvas.width = canvas.height = 1;
    if (!url.startsWith(PNG)) throw new Error(UNREADABLE);
    if (url.length <= limit) return url.slice(PNG.length);
  }
  throw new Error("Choose a smaller photo.");
}

export const WALLPAPER_LIMIT = 880_000;
export const WALLPAPER_EDGE = 2200;

export function encodeWallpaper(picture: ImageBitmap): string {
  for (let edge = WALLPAPER_EDGE; edge > 164; edge = Math.floor(edge * 0.8)) {
    const canvas = drawPicture(picture, edge);
    let url = canvas.toDataURL("image/png");
    if (url.length > WALLPAPER_LIMIT) {
      const context = canvas.getContext("2d")!;
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = "#101316";
      context.fillRect(0, 0, canvas.width, canvas.height);
      url = canvas.toDataURL("image/jpeg", 0.91);
    }
    canvas.width = canvas.height = 1;
    if (!url.startsWith(PNG) && !url.startsWith("data:image/jpeg;base64,"))
      throw new Error(UNREADABLE);
    if (url.length <= WALLPAPER_LIMIT) return url;
  }
  throw new Error("Choose a smaller photo.");
}

/** The larger drawing is local only. The question takes just wire. */
/**
 * An attached picture: its preview, what goes on the wire, the wallpaper it would make. A moving
 * one (#3353) carries its read loop too, and is never sent: it is only ever a local wallpaper.
 */
export type Reference = {
  preview: string;
  wire: string;
  wallpaper?: string;
  moving?: MovingRead;
};

/** Refit from the full local previews each time so removing one restores detail to the others. */
export async function fitReferences(retained: Reference[], files: File[]): Promise<Reference[]> {
  const count = retained.length + files.length;
  if (count > ASK_IMAGE_COUNT) throw new Error(LIMIT_LINE);
  const limit = Math.floor(ASK_IMAGE_CHARS / count);
  const previews: Omit<Reference, "wire">[] = [...retained];
  for (const file of files)
    previews.push(
      await readPicture(file, (picture) => ({
        preview: preview(picture, 960 * 1024),
        wallpaper: encodeWallpaper(picture),
      })),
    );
  const result: Reference[] = [];
  for (const item of previews) {
    const source = item.preview;
    let wire = source;
    if (source.length > limit) {
      const bytes = Uint8Array.from(atob(source), (char) => char.charCodeAt(0));
      wire = await readPicture(new Blob([bytes], { type: "image/png" }), (picture) =>
        preview(picture, limit),
      );
    }
    result.push({ ...item, wire });
  }
  return result;
}

/** Check and redraw the program's inline artwork before storing or showing it. */
export async function normalizeArtwork(answer: unknown) {
  if (!answer || typeof answer !== "object") throw new Error(UNREADABLE);
  const { route, model, photo } = answer as Record<string, unknown>;
  if (
    route !== "chatgpt" ||
    model !== "gpt-image" ||
    typeof photo !== "string" ||
    photo.length > 3 * 1024 * 1024 ||
    new TextEncoder().encode(JSON.stringify(answer)).length > 3 * 1024 * 1024
  )
    throw new Error(UNREADABLE);
  const header = /^data:(image\/(?:png|jpeg));base64,/.exec(photo);
  if (!header) throw new Error(UNREADABLE);
  const data = photo.slice(header[0].length);
  if (data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error(UNREADABLE);
  const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
  return readPicture(
    new Blob([bytes], { type: header[1]! }),
    (picture) => {
      if (picture.width !== 1536 || picture.height !== 1024) throw new Error(UNREADABLE);
      // Keep the full landscape for later edits. A PNG from the program may be
      // transparent, so flatten it before encoding the local JPEG.
      const canvas = drawPicture(picture, 1536);
      try {
        const context = canvas.getContext("2d")!;
        context.globalCompositeOperation = "destination-over";
        context.fillStyle = "#101316";
        context.fillRect(0, 0, canvas.width, canvas.height);
        for (const quality of [0.92, 0.88, 0.83, 0.77, 0.7, 0.6, 0.5, 0.42]) {
          const url = canvas.toDataURL("image/jpeg", quality);
          if (!url.startsWith("data:image/jpeg;base64,")) throw new Error(UNREADABLE);
          if (url.length <= WALLPAPER_LIMIT) return url;
        }
      } finally {
        canvas.width = canvas.height = 1;
      }
      throw new Error(UNREADABLE);
    },
    1536 * 1024,
  );
}

export const artworkPreview = (source: Blob) =>
  readPicture(source, (image) => preview(image, ASK_IMAGE_CHARS), 2400 * 2400);
