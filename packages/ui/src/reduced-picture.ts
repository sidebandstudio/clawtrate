// A picture larger than the host hands a viewer whole (`MAX_PICTURE_BYTES`), drawn from a copy
// made on this device. Its bytes arrive a piece at a time (`PicturePiece`); its size is read from
// its header before anything decodes it, and one of more than `MAX_REDUCED_PICTURE_PIXELS` is
// never decoded; and it is reduced in a worker of its own (`reduced-picture-worker.ts`), never on
// the page's thread, to no more than `DISPLAY_PICTURE_SIDE` on its long side. Only that copy is
// kept, as a `data:` address the page's policy allows, and kept on this device while the page is
// open (`MAX_REDUCED_PICTURE_CACHE_CHARS`, the oldest drawn leaving first), so a picture scrolled
// back to is never read or decoded again. Nothing is sent to make it.

import {
  DISPLAY_PICTURE_SIDE,
  fromBase64,
  isReducedPictureArea,
  MAX_REDUCED_PICTURE_CACHE_CHARS,
  MAX_REDUCED_PICTURE_MS,
  pictureDimensions,
  type PicturePiece,
  type ClawtrateState,
} from "@clawtrate/core";
import { shownStamp } from "./stamp.ts";
import { WANTED_CHECK_MS } from "./work/docx/worker.ts";

export type ReducedPicture =
  | { status: "shown"; url: string }
  | { status: "not-a-picture" }
  | { status: "failed"; message: string };

const INCOMPLETE = "The picture arrived incomplete.";
const NOT_DRAWN = "This device couldn't draw the picture.";

/**
 * Every byte of the picture, from its first piece: `next` asks for the piece at an offset. A piece
 * that isn't the next one of the same picture, or a read that answers anything but a piece, ends it.
 */
export async function collectPieces(
  first: PicturePiece,
  next: (offset: number) => Promise<unknown>,
): Promise<Uint8Array | { status: "failed"; message: string }> {
  const whole = new Uint8Array(first.bytes);
  let piece: PicturePiece = first;
  let at = 0;
  for (;;) {
    const bytes = fromBase64(piece.data);
    if (
      bytes === null ||
      piece.offset !== at ||
      piece.bytes !== first.bytes ||
      piece.mimeType !== first.mimeType ||
      at + bytes.length > whole.length ||
      (bytes.length === 0 && !piece.done)
    )
      return { status: "failed", message: INCOMPLETE };
    whole.set(bytes, at);
    at += bytes.length;
    if (piece.done) return at === whole.length ? whole : { status: "failed", message: INCOMPLETE };
    let read: unknown;
    try {
      read = await next(at);
    } catch (error) {
      return { status: "failed", message: error instanceof Error ? error.message : String(error) };
    }
    if (
      typeof read !== "object" ||
      read === null ||
      (read as { status?: unknown }).status !== "piece"
    )
      return { status: "failed", message: INCOMPLETE };
    piece = read as PicturePiece;
  }
}

/** The size the copy is drawn at: the picture's own, made no longer than `DISPLAY_PICTURE_SIDE`. */
export function displaySize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, DISPLAY_PICTURE_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** What the page needs of the worker: so a test can stand one in. */
export type ReduceWorker = {
  onmessage: ((event: MessageEvent<{ ok: boolean; doc?: string }>) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: unknown, transfer: Transferable[]): void;
  terminate(): void;
};

const newWorker = (): ReduceWorker =>
  new Worker(new URL("./reduced-picture-worker.ts", import.meta.url), {
    type: "module",
    name: "picture",
  });

/**
 * The picture reduced in a worker of its own: its bytes move there (they are the page's no more),
 * and the worker is ended however the reduction ends: its answer, an error, no answer within
 * `MAX_REDUCED_PICTURE_MS`, or the picture no longer wanted (`wanted`, checked every
 * `WANTED_CHECK_MS`). The `data:` address of the copy, or null.
 */
function reduceInWorker(
  asked: { bytes: Uint8Array; type: string; width: number; height: number },
  wanted: () => boolean,
  make: () => ReduceWorker,
): Promise<string | null> {
  return new Promise((resolve) => {
    let worker: ReduceWorker | null = null;
    const end = (url: string | null) => {
      if (!worker) return;
      const ended = worker;
      worker = null;
      clearTimeout(deadline);
      clearInterval(watch);
      ended.onmessage = ended.onmessageerror = ended.onerror = null;
      ended.terminate();
      resolve(url);
    };
    try {
      worker = make();
    } catch {
      resolve(null);
      return;
    }
    worker.onmessage = (event) =>
      end(event.data?.ok && typeof event.data.doc === "string" ? event.data.doc : null);
    worker.onmessageerror = () => end(null);
    worker.onerror = () => end(null);
    const deadline = setTimeout(() => end(null), MAX_REDUCED_PICTURE_MS);
    const watch = setInterval(() => {
      if (!wanted()) end(null);
    }, WANTED_CHECK_MS);
    const { buffer } = asked.bytes;
    try {
      worker.postMessage(
        { bytes: buffer, type: asked.type, width: asked.width, height: asked.height },
        [buffer],
      );
    } catch {
      end(null);
    }
  });
}

/**
 * The copy of `bytes` this device draws. A picture whose header says no size, or of more than
 * `MAX_REDUCED_PICTURE_PIXELS`, is never decoded: it is no picture drawn here. The bytes move to
 * the worker: `bytes` is empty after.
 */
export async function reducedPicture(
  bytes: Uint8Array,
  mimeType: string,
  wanted: () => boolean = () => true,
  make: () => ReduceWorker = newWorker,
): Promise<ReducedPicture> {
  const size = pictureDimensions(mimeType, bytes);
  if (!isReducedPictureArea(size)) return { status: "not-a-picture" };
  const shown = displaySize(size!.width, size!.height);
  // A whole buffer of its own, so only these bytes move.
  const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
  const url = await reduceInWorker(
    { bytes: own ? bytes : bytes.slice(), type: mimeType, ...shown },
    wanted,
    make,
  );
  return url === null ? { status: "failed", message: NOT_DRAWN } : { status: "shown", url };
}

// The copies kept on this device, newest last, while the page is open. ----------------------------

// The cache outlives a conversation. Two engines can assign the same ids to different pictures.
export function pictureSource({
  botHomeId,
  connection,
}: Pick<ClawtrateState, "botHomeId" | "connection">) {
  const stamp = shownStamp(connection);
  return {
    stamp,
    key: (task: string, artifactOrMessage: string, index?: number) =>
      JSON.stringify([botHomeId, stamp.gatewayId, stamp.target, task, artifactOrMessage, index]),
  };
}

const kept = new Map<string, string>();
let keptChars = 0;

/** The copy kept for `key`, made newest; undefined for none. */
export function keptPicture(key: string): string | undefined {
  const url = kept.get(key);
  if (url === undefined) return undefined;
  kept.delete(key);
  kept.set(key, url);
  return url;
}

/**
 * Keeps `url` for `key`: the oldest drawn leave first, until all kept fit in
 * `MAX_REDUCED_PICTURE_CACHE_CHARS`. One larger than that alone isn't kept.
 */
export function keepPicture(key: string, url: string): void {
  const known = kept.get(key);
  if (known !== undefined) {
    kept.delete(key);
    keptChars -= known.length;
  }
  if (url.length > MAX_REDUCED_PICTURE_CACHE_CHARS) return;
  kept.set(key, url);
  keptChars += url.length;
  for (const [oldest, each] of kept) {
    if (keptChars <= MAX_REDUCED_PICTURE_CACHE_CHARS) break;
    kept.delete(oldest);
    keptChars -= each.length;
  }
}

/** The characters kept now, and how many copies: for a test. */
export const keptSize = () => ({ chars: keptChars, copies: kept.size });

/** Forgets every copy kept: for a test. */
export function forgetKept(): void {
  kept.clear();
  keptChars = 0;
}

/**
 * A picture read a piece at a time, collected and drawn from its reduced copy, which is kept under
 * `key`: a caller that finds it kept (`keptPicture`) reads and decodes nothing.
 */
export async function drawPieces(
  key: string,
  first: PicturePiece,
  next: (offset: number) => Promise<unknown>,
  wanted: () => boolean = () => true,
): Promise<ReducedPicture> {
  const bytes = await collectPieces(first, next);
  if (!(bytes instanceof Uint8Array)) return bytes;
  const drawn = await reducedPicture(bytes, first.mimeType, wanted);
  if (drawn.status === "shown") keepPicture(key, drawn.url);
  return drawn;
}
