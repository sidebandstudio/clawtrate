// A person's own moving wallpaper (#3353): a muted, looping MP4 or WebM video, or an animated WebP
// or GIF. What kind a file is, read from its first bytes, never from its name or the type it
// claims; the limits a file must keep; and each line that says why one is refused. Nothing here
// decodes a file: `moving-read.ts` does, on the page, within these limits.

export type MovingKind = "video" | "webp" | "gif";

/** The longest and shortest a video's loop may be, in seconds, and the most bytes it may hold. */
export const VIDEO_MAX_SECONDS = 20;
export const VIDEO_MIN_SECONDS = 2;
export const VIDEO_MAX_BYTES = 24 * 1024 * 1024;
/** The largest a video's frame may be: 1080p, either way up. */
export const VIDEO_MAX_EDGE = 1920;
export const VIDEO_MAX_SHORT_EDGE = 1080;
/** The most frames and bytes an animated picture may have. */
export const PICTURE_MAX_FRAMES = 300;
export const PICTURE_MAX_BYTES = 8 * 1024 * 1024;

export const MOVING_LINES = {
  videoLong: "This video is longer than 20 seconds. Try another video.",
  videoShort: "This video is shorter than 2 seconds. Try another video.",
  videoLarge: "This video is larger than 24 MB. Try another video.",
  videoFrame: "This video is larger than 1080p. Try another video.",
  pictureFrames: "This picture has more than 300 frames. Try another picture.",
  pictureLarge: "This picture is larger than 8 MB. Try another picture.",
  /** Said after a theme whose wallpaper moves is exported, after the file's name. */
  exported: "Its wallpaper is saved as a still frame.",
} as const;

const ascii = (bytes: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...bytes.subarray(from, to));

/**
 * What a file is, from its first bytes: a video (WebM or MP4), a WebP or a GIF picture, which may
 * or may not be animated; null for anything else, a PNG or JPEG included, which stay stills.
 */
export function movingKindOf(head: Uint8Array): MovingKind | null {
  if (head.length < 12) return null;
  // WebM and Matroska: the EBML header.
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "video";
  // MP4 and its family: a box named `ftyp` first.
  if (ascii(head, 4, 8) === "ftyp") return "video";
  if (ascii(head, 0, 6) === "GIF87a" || ascii(head, 0, 6) === "GIF89a") return "gif";
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return "webp";
  return null;
}

/** The most a GIF's or WebP's frames are counted from at once, when read from its file. */
export const READ_WINDOW = 64 * 1024;

/**
 * The walk that counts a GIF's or WebP's frames, up to `upTo`, from its own structure without
 * decoding any of them: one is a still picture, more a moving one. It asks for each byte it reads by
 * its offset in a file of `size` bytes, so one walk serves a file in memory and one read a window at
 * a time. A file that ends early counts the frames it has; one with no frame found counts none.
 */
function* frameWalk(
  size: number,
  kind: "gif" | "webp",
  upTo: number,
): Generator<number, number, number> {
  function* byte(at: number): Generator<number, number | undefined, number> {
    return at < size ? yield at : undefined;
  }
  function* word(at: number): Generator<number, string, number> {
    let text = "";
    for (let i = 0; i < 4; i += 1) text += String.fromCharCode((yield* byte(at + i)) ?? 0);
    return text;
  }
  function* uint32(at: number): Generator<number, number, number> {
    let value = 0;
    for (let i = 0; i < 4; i += 1) value += ((yield* byte(at + i)) ?? 0) * 2 ** (8 * i);
    return value;
  }
  let frames = 0;
  if (kind === "webp") {
    // A plain WebP is one frame. An extended one says whether it is animated, and holds one
    // frame chunk for each frame, up to the end its RIFF header gives.
    if (size < 21 || (yield* word(12)) !== "VP8X") return size < 16 ? 0 : 1;
    if (!((yield* byte(20))! & 0x02)) return 1;
    const end = Math.min(size, 8 + (yield* uint32(4)));
    for (let at = 30; at + 8 <= end && frames < upTo;) {
      // Counted as far as asked: the answer is known at this frame, so nothing more is read.
      if ((yield* word(at)) === "ANMF" && ++frames >= upTo) return frames;
      const length = yield* uint32(at + 4);
      at += 8 + length + (length % 2);
    }
    return frames;
  }
  // A GIF: its header and screen, the global colour table, then blocks until the trailer. Each
  // image descriptor is one frame; extensions and image data are runs of sized sub-blocks.
  if (size < 13) return 0;
  const table = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let at = 13 + table((yield* byte(10))!);
  while (at < size && frames < upTo) {
    const block = yield* byte(at);
    if (block === 0x21) at += 2;
    else if (block === 0x2c) {
      // Counted as far as asked: the answer is known at this frame, before its image data.
      if (++frames >= upTo) return frames;
      at += 10 + table((yield* byte(at + 9)) ?? 0) + 1;
    } else break;
    while (at < size) {
      const length = (yield* byte(at))!;
      at += 1 + length;
      if (length === 0) break;
    }
  }
  return frames;
}

/** How many frames a GIF or WebP in memory holds, up to `upTo` (`frameWalk`). */
export function pictureFrames(bytes: Uint8Array, kind: "gif" | "webp", upTo = Infinity): number {
  const walk = frameWalk(bytes.length, kind, upTo);
  let step = walk.next();
  while (!step.done) step = walk.next(bytes[step.value]!);
  return step.value;
}

/**
 * How many frames a GIF or WebP file holds, up to `upTo` (`frameWalk`), read a window of at most
 * `READ_WINDOW` bytes at a time and only as far as the walk goes: never the whole file at once.
 */
export async function fileFrames(file: Blob, kind: "gif" | "webp", upTo = Infinity) {
  const walk = frameWalk(file.size, kind, upTo);
  let window = new Uint8Array(0);
  let from = 0;
  let step = walk.next();
  while (!step.done) {
    const at = step.value;
    if (at < from || at >= from + window.length) {
      from = window.length === 0 ? 0 : at;
      window = new Uint8Array(await file.slice(from, from + READ_WINDOW).arrayBuffer());
    }
    step = walk.next(window[at - from]!);
  }
  return step.value;
}

/** The type a clip of `kind` is kept and played as, from what its bytes are. */
export function movingType(kind: MovingKind, head: Uint8Array): string {
  if (kind === "gif") return "image/gif";
  if (kind === "webp") return "image/webp";
  return ascii(head, 4, 8) === "ftyp" ? "video/mp4" : "video/webm";
}

/** Why a video is refused, or null: its size first, then its length, then its frame. */
export function videoRefusal(video: {
  bytes: number;
  seconds: number;
  width: number;
  height: number;
}): string | null {
  if (video.bytes > VIDEO_MAX_BYTES) return MOVING_LINES.videoLarge;
  if (!(video.seconds <= VIDEO_MAX_SECONDS)) return MOVING_LINES.videoLong;
  if (!(video.seconds >= VIDEO_MIN_SECONDS)) return MOVING_LINES.videoShort;
  const long = Math.max(video.width, video.height);
  const short = Math.min(video.width, video.height);
  if (long > VIDEO_MAX_EDGE || short > VIDEO_MAX_SHORT_EDGE) return MOVING_LINES.videoFrame;
  return null;
}

/** Why an animated picture is refused, or null: its size first, then its frames. */
export function pictureRefusal(picture: { bytes: number; frames: number }): string | null {
  if (picture.bytes > PICTURE_MAX_BYTES) return MOVING_LINES.pictureLarge;
  if (picture.frames > PICTURE_MAX_FRAMES) return MOVING_LINES.pictureFrames;
  return null;
}

/** `count` moments evenly across a loop of `length`, each in the middle of its share of it. */
export function sampleTimes(length: number, count: number): number[] {
  return Array.from({ length: count }, (_, at) => ((at + 0.5) * length) / count);
}

/** The index of the sample whose brightness is the median of all: the loop's still frame. */
export function posterIndex(brightness: number[]): number {
  const order = brightness.map((value, at) => [value, at] as const).sort((a, b) => a[0] - b[0]);
  return order[Math.floor((order.length - 1) / 2)]?.[1] ?? 0;
}
