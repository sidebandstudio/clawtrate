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

/**
 * How many frames a GIF or WebP holds, counted from its own structure without decoding any of
 * them, up to `upTo`: one is a still picture, more a moving one. A file that ends early counts
 * the frames it has; one with no frame found counts none.
 */
export function pictureFrames(bytes: Uint8Array, kind: "gif" | "webp", upTo = Infinity): number {
  let frames = 0;
  if (kind === "webp") {
    // A plain WebP is one frame. An extended one says whether it is animated, and holds one
    // frame chunk for each frame.
    if (bytes.length < 21 || ascii(bytes, 12, 16) !== "VP8X") return bytes.length < 16 ? 0 : 1;
    if (!(bytes[20]! & 0x02)) return 1;
    for (let at = 30; at + 8 <= bytes.length && frames < upTo;) {
      const size =
        (bytes[at + 4]! | (bytes[at + 5]! << 8) | (bytes[at + 6]! << 16)) +
        bytes[at + 7]! * 2 ** 24;
      if (ascii(bytes, at, at + 4) === "ANMF") frames++;
      at += 8 + size + (size % 2);
    }
    return frames;
  }
  // A GIF: its header and screen, the global colour table, then blocks until the trailer. Each
  // image descriptor is one frame; extensions and image data are runs of sized sub-blocks.
  if (bytes.length < 13) return 0;
  const table = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let at = 13 + table(bytes[10]!);
  while (at < bytes.length && frames < upTo) {
    const block = bytes[at];
    if (block === 0x21) at += 2;
    else if (block === 0x2c) {
      frames++;
      at += 10 + table(bytes[at + 9] ?? 0) + 1;
    } else break;
    while (at < bytes.length) {
      const size = bytes[at]!;
      at += 1 + size;
      if (size === 0) break;
    }
  }
  return frames;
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
