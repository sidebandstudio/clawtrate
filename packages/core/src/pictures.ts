// A picture a bot handed over in a task, read for the conversation (F-535).
//
// The gateway puts an `image` block with an `artifactId` on the bot's message
// (for `image_generate`, on the message of the turn it starts by itself when
// the picture is ready). `artifacts.download` turns that id into a path on the
// gateway's own origin with a ticket that lasts five minutes. Only that answer,
// in that exact form, is fetched, by the host: never an address a message
// names, and the ticketed address never reaches a viewer (docs/decisions.md,
// "Addresses a gateway hands the client"). The bytes are bounded, must be one
// of a few picture types, and must start as that type does.
//
// A picture a person sent shows from this app's own copy while it holds one.
// Without one, the host reads it back from the gateway's media route
// (`fetchInboundPicture`), and only at a protected address: see that function.

import { fromBase64 } from "./bytes.ts";
import type { FileTransferStart } from "./files.ts";

/** The largest picture shown: Clawtrate's limit for any file it hands a viewer. */
export const MAX_PICTURE_BYTES = 5_242_880;
/**
 * The largest picture drawn from a reduced copy: the most a person can send on the engine (its
 * `MAX_SENT_FILE_BYTES`). A picture over `MAX_PICTURE_BYTES` and at most this is read a piece at a
 * time (`PicturePiece`), and the viewer draws a copy of it no longer than `DISPLAY_PICTURE_SIDE`
 * on its long side. The host never holds more of it than one piece.
 */
export const MAX_REDUCED_PICTURE_BYTES = 33_554_432;
/** The long side, in pixels, of the copy a viewer draws of a picture over `MAX_PICTURE_BYTES`. */
export const DISPLAY_PICTURE_SIDE = 2048;
/**
 * The most pixels, width times height as its header says them, of a picture a viewer reduces: one
 * with more is never decoded, and stays a file row (100 megapixels).
 */
export const MAX_REDUCED_PICTURE_PIXELS = 100_000_000;
/**
 * The reduced copies a viewer keeps, by their `data:` addresses' characters, so a picture scrolled
 * back to is never read or decoded again: the oldest drawn leaves first.
 */
export const MAX_REDUCED_PICTURE_CACHE_CHARS = 32 * 1024 * 1024;
/** How long one picture's reduction may take in its worker, in milliseconds. */
export const MAX_REDUCED_PICTURE_MS = 20_000;

/**
 * Whether a viewer reduces a picture of this width and height: each at least one pixel, and at
 * most `MAX_REDUCED_PICTURE_PIXELS` in all. Anything else is never decoded.
 */
export const isReducedPictureArea = (size: { width: number; height: number } | undefined) =>
  size !== undefined &&
  size.width >= 1 &&
  size.height >= 1 &&
  size.width * size.height <= MAX_REDUCED_PICTURE_PIXELS;

/** The picture types a conversation draws, and how each one's bytes begin. */
const SIGNATURES: Record<string, number[][]> = {
  "image/png": [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  "image/jpeg": [[0xff, 0xd8, 0xff]],
  "image/gif": [
    [0x47, 0x49, 0x46, 0x38, 0x37, 0x61],
    [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
  ],
  // "RIFF", four bytes of length, then "WEBP".
  "image/webp": [[0x52, 0x49, 0x46, 0x46, -1, -1, -1, -1, 0x57, 0x45, 0x42, 0x50]],
};

/**
 * One piece of a picture over `MAX_PICTURE_BYTES` and at most `MAX_REDUCED_PICTURE_BYTES`, from
 * `offset`: the read asked again from `offset` plus the piece's length gives the next, until
 * `done`. `bytes` is the picture's whole size. The viewer draws a reduced copy of it.
 */
export type PicturePiece = {
  status: "piece";
  mimeType: string;
  bytes: number;
  offset: number;
  /** The piece's bytes, in base64. */
  data: string;
  done: boolean;
};

export type ChatPictureRead =
  | PicturePiece
  | {
      status: "content";
      kind: "image";
      mimeType: string;
      /** The exact number of bytes fetched. */
      bytes: number;
      transfer: FileTransferStart;
    }
  /**
   * `answered` is the HTTP status the gateway answered the read with, when that answer is why it
   * failed. Only `fetchInboundPicture` sets it, from the response it read; `message` is words for
   * a person, and nothing reads a status from them.
   */
  | { status: "failed"; message: string; answered?: number };

/**
 * A picture a person sent (`readSentPicture`), from this app's own copy or read
 * back from the gateway: the same answer as a bot's, where `failed` is a read
 * that may work if tried again; `not-a-picture` when its bytes aren't one of the
 * types drawn or it is over 5 MB, whatever it was named; `cannot-load` when this
 * app holds no copy and can't read it back over this connection; `gone` when the
 * gateway said it no longer has it.
 */
export type SentPictureRead =
  | ChatPictureRead
  | { status: "not-a-picture" }
  | { status: "cannot-load" }
  | { status: "gone" };

const failed = (message: string): ChatPictureRead => ({ status: "failed", message });

/**
 * Whether a picture of this type and size is drawn: whole up to `MAX_PICTURE_BYTES`, from a reduced
 * copy up to `MAX_REDUCED_PICTURE_BYTES`. An unknown size is drawn, as before.
 */
export function isDrawnPictureSize(
  mimeType: string | null | undefined,
  bytes: number | null,
): boolean {
  return isShownPictureType(mimeType) && (bytes === null || bytes <= MAX_REDUCED_PICTURE_BYTES);
}

/** Whether a picture of this size is read a piece at a time and drawn from a reduced copy. */
export const isReducedPictureSize = (bytes: number): boolean =>
  bytes > MAX_PICTURE_BYTES && bytes <= MAX_REDUCED_PICTURE_BYTES;

/**
 * Whether what follows a JPEG's marker isn't a length: the image's data, its start or end, or a
 * marker that stands alone. Before the frame's header no size can be read past one: a decoder goes
 * on from there in its own way.
 */
export const hasNoLength = (marker: number): boolean =>
  marker <= 0x01 || (marker >= 0xd0 && marker <= 0xda);

/**
 * A picture's width and height as its header says them, never decoded: what a viewer checks
 * before it decodes a picture to reduce it. Undefined when the header is cut short or says none.
 * The engine's agents read the same headers (`pictureSize` in `@clawtrate/agents`).
 */
export function pictureDimensions(
  mimeType: string,
  bytes: Uint8Array,
): { width: number; height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const has = (offset: number, length: number) => offset + length <= bytes.byteLength;
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const type = mimeType.toLowerCase();
  if (type === "image/png") {
    if (!has(0, 24) || tag(12) !== "IHDR") return undefined;
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (type === "image/gif") {
    return has(0, 10)
      ? { width: view.getUint16(6, true), height: view.getUint16(8, true) }
      : undefined;
  }
  if (type === "image/webp") {
    if (!has(0, 30)) return undefined;
    const chunk = tag(12);
    if (chunk === "VP8 " && view.getUint8(23) === 0x9d && view.getUint16(24) === 0x012a)
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    if (chunk === "VP8L" && view.getUint8(20) === 0x2f) {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    const wide = (offset: number) =>
      view.getUint16(offset, true) + (view.getUint8(offset + 2) << 16);
    return chunk === "VP8X" ? { width: wide(24) + 1, height: wide(27) + 1 } : undefined;
  }
  if (type !== "image/jpeg") return undefined;
  // Each segment after the start says its marker and length, up to the frame's, which says the size.
  for (let offset = 2; has(offset, 4);) {
    if (view.getUint8(offset) !== 0xff) return undefined;
    const marker = view.getUint8(offset + 1);
    // Any number of 0xFF may stand before a marker.
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return has(offset + 5, 4)
        ? { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) }
        : undefined;
    }
    if (hasNoLength(marker)) return undefined;
    offset += 2 + view.getUint16(offset + 2);
  }
  return undefined;
}

/** The widest or tallest picture of a bot's that is decoded, and the most pixels. */
const MAX_BOT_PICTURE_SIDE = 8192;
const MAX_BOT_PICTURE_PIXELS = 16_000_000;
/** Whether a bot's picture of this size, as its header says it, may be decoded. */
export const isDecodableSize = ({ width, height }: { width: number; height: number }): boolean =>
  width >= 1 &&
  height >= 1 &&
  width <= MAX_BOT_PICTURE_SIDE &&
  height <= MAX_BOT_PICTURE_SIDE &&
  width * height <= MAX_BOT_PICTURE_PIXELS;

/** Whether a conversation draws pictures of this type (PNG, JPEG, GIF or WebP). */
export function isShownPictureType(mimeType: string | null | undefined): boolean {
  return typeof mimeType === "string" && Object.hasOwn(SIGNATURES, mimeType.toLowerCase());
}

/** A file's bytes are one of the picture types drawn, as it is named. */
export function isDrawnPicture(mimeType: string, bytes: Uint8Array | null): boolean {
  return (
    isShownPictureType(mimeType) && bytes !== null && matchesType(mimeType.toLowerCase(), bytes)
  );
}

/**
 * A picture from the engine's bytes or this app's sent copy, held to the same rules as
 * one the gateway gives: one of the types drawn, at most `MAX_PICTURE_BYTES`,
 * starting as its type does. Nothing is fetched. A larger one is no picture
 * here, as the gateway's read-back says of one: on the engine, a picture over
 * `MAX_PICTURE_BYTES` is read a piece at a time instead (`PicturePiece`).
 */
export function ownPictureRead(
  file: { mimeType: string; content: string | Uint8Array },
  start: (bytes: Uint8Array) => FileTransferStart,
): SentPictureRead {
  const mimeType = file.mimeType.toLowerCase();
  const bytes = typeof file.content === "string" ? fromBase64(file.content) : file.content;
  if (!bytes || !isDrawnPicture(mimeType, bytes)) return { status: "not-a-picture" };
  if (bytes.length > MAX_PICTURE_BYTES) return { status: "not-a-picture" };
  try {
    return {
      status: "content",
      kind: "image",
      mimeType,
      bytes: bytes.length,
      transfer: start(bytes),
    };
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}

/** The gateway's own HTTP origin, from the connection's address; null for anything else. */
export function gatewayOrigin(gatewayUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(gatewayUrl);
  } catch {
    return null;
  }
  const scheme = url.protocol === "ws:" ? "http:" : url.protocol === "wss:" ? "https:" : null;
  return scheme && url.host ? `${scheme}//${url.host}` : null;
}

/** The picture type the bytes really are, from how they begin; null when they are none drawn. */
export function pictureTypeOf(bytes: Uint8Array): string | null {
  return Object.keys(SIGNATURES).find((type) => matchesType(type, bytes)) ?? null;
}

/** The most saves the host remembers for Show in Finder, of pictures and files (#7508, #8996). */
export const MAX_OPENED_PICTURES = 100;
/** The most requests to open a picture in the default app that may wait at once; one more is refused. */
export const MAX_WAITING_PICTURE_OPENS = 2;
/** The widest or tallest picture, in pixels, the desktop host writes for the default app. */
export const MAX_OPENED_PICTURE_SIDE = 16_384;
/** The most pixels, width times height, of a picture the desktop host writes for the default app. */
export const MAX_OPENED_PICTURE_PIXELS = 67_108_864;

/** The file extension for each picture type drawn. */
export const PICTURE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** The picture's own bytes and the type they really are, from the `data:` address it was drawn from. */
export function pictureBytes(url: string): { bytes: Uint8Array; type: string } | null {
  const match = /^data:[^,;]*;base64,(.*)$/s.exec(url);
  const bytes = match ? fromBase64(match[1]!) : null;
  const type = bytes ? pictureTypeOf(bytes) : null;
  return bytes && type ? { bytes, type } : null;
}

/** The name it is saved or opened under: its own, or "picture", with the extension of its real type. */
export function pictureFileName(name: string | null, type: string): string {
  const stem = (name ?? "").replace(/\.[^.]*$/, "").trim();
  return `${stem || "picture"}.${PICTURE_EXTENSIONS[type]}`;
}

/** The bytes start as their declared type's do. */
export function matchesType(mimeType: string, bytes: Uint8Array): boolean {
  return (SIGNATURES[mimeType] ?? []).some(
    (signature) =>
      bytes.length >= signature.length &&
      signature.every((byte, index) => byte < 0 || bytes[index] === byte),
  );
}
