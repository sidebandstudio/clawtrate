// A moving wallpaper read on the page (#3353): a video through a detached `<video>`, an animated
// picture through `ImageDecoder`, each within its limits (`moving.ts`). Frames are sampled evenly
// across the loop; the one of median brightness is its still frame, kept as today's photo is, for
// the side framings, a held animated picture and an exported theme. Text surfaces are checked
// against every sampled frame together, so the step taken is the worst frame's ("what's drawn is
// what's checked"), and the step is kept by what it was checked against, so a load skips the check.

import { sha256Hex, utf8Bytes } from "@clawtrate/core";
import type { ArtContrast } from "./art-contrast.ts";
import { ART_CONTRAST } from "./art-contrast.ts";
import { encodeWallpaper, UNREADABLE } from "./designer/picture.ts";
import { framingOf } from "./layout.ts";
import {
  fileFrames,
  movingKindOf,
  movingType,
  PICTURE_MAX_BYTES,
  pictureRefusal,
  posterIndex,
  sampleTimes,
  VIDEO_MAX_BYTES,
  videoRefusal,
  type MovingKind,
} from "./moving.ts";
import type { Theme } from "./themes.ts";
import { checkPixelsOverTheme, RENDER_ERROR } from "./wallpaper.ts";
import {
  getCheck,
  getClip,
  putCheck,
  putClip,
  putPicture,
  wallpaperId,
} from "./wallpaper-storage.ts";

type Paint = Pick<Theme, "light" | "dark" | "look" | "layout">;

/** How many frames of a loop are checked, and the largest edge each is checked at. */
const SAMPLES = 12;
const CHECK_EDGE = 720;

/** A file a moving wallpaper's limits refused: its line is what the person reads. */
export class MovingRefused extends Error {}

/** A loop read: its file as kept, its kind, its still frame, and its sampled frames' pixels. */
export type MovingRead = {
  kind: MovingKind;
  clip: Blob;
  poster: string;
  pixels: Uint8ClampedArray;
};

/** A frame drawn at the check's size: its pixels and its mean brightness. */
function sample(source: CanvasImageSource, width: number, height: number) {
  const scale = Math.min(1, CHECK_EDGE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error(RENDER_ERROR);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4)
    sum += 0.2126 * pixels[i]! + 0.7152 * pixels[i + 1]! + 0.0722 * pixels[i + 2]!;
  canvas.width = canvas.height = 1;
  return { pixels, brightness: sum / (pixels.length / 4) };
}

/** Every sampled frame's pixels in one run, for the one pass the contrast check makes. */
function together(frames: Uint8ClampedArray[]) {
  const all = new Uint8ClampedArray(frames.reduce((sum, each) => sum + each.length, 0));
  let at = 0;
  for (const each of frames) {
    all.set(each, at);
    at += each.length;
  }
  return all;
}

const once = (target: EventTarget, name: string) =>
  new Promise<void>((resolve, reject) => {
    const done = () => {
      target.removeEventListener(name, done);
      target.removeEventListener("error", failed);
      resolve();
    };
    const failed = () => {
      target.removeEventListener(name, done);
      target.removeEventListener("error", failed);
      reject(new Error(UNREADABLE));
    };
    target.addEventListener(name, done);
    target.addEventListener("error", failed);
  });

async function readVideo(clip: Blob): Promise<Omit<MovingRead, "kind" | "clip">> {
  // Its size before anything of it is decoded.
  const tooLarge = videoRefusal({ bytes: clip.size, seconds: 2, width: 1, height: 1 });
  if (tooLarge) throw new MovingRefused(tooLarge);
  const url = URL.createObjectURL(clip);
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  try {
    const ready = once(video, "loadedmetadata");
    video.src = url;
    await ready;
    const refused = videoRefusal({
      bytes: clip.size,
      seconds: video.duration,
      width: video.videoWidth,
      height: video.videoHeight,
    });
    if (refused) throw new MovingRefused(refused);
    const seek = async (time: number) => {
      const seeked = once(video, "seeked");
      video.currentTime = time;
      await seeked;
    };
    const times = sampleTimes(video.duration, SAMPLES);
    const frames: ReturnType<typeof sample>[] = [];
    for (const time of times) {
      await seek(time);
      frames.push(sample(video, video.videoWidth, video.videoHeight));
    }
    await seek(times[posterIndex(frames.map((each) => each.brightness))]!);
    const still = await createImageBitmap(video);
    try {
      return {
        poster: encodeWallpaper(still),
        pixels: together(frames.map((each) => each.pixels)),
      };
    } finally {
      still.close();
    }
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** An animated picture; null for a picture of one frame, which stays a still. */
async function readPicture(
  clip: Blob,
  type: string,
): Promise<Omit<MovingRead, "kind" | "clip"> | null> {
  if (typeof ImageDecoder !== "function") throw new Error(RENDER_ERROR);
  // Its size before anything of it is decoded.
  const tooLarge = pictureRefusal({ bytes: clip.size, frames: 0 });
  if (tooLarge) throw new MovingRefused(tooLarge);
  const decoder = new ImageDecoder({ data: await clip.arrayBuffer(), type });
  try {
    await decoder.tracks.ready;
    await decoder.completed;
    const track = decoder.tracks.selectedTrack;
    const count = track?.frameCount ?? 0;
    if (count <= 1) return null;
    const refused = pictureRefusal({ bytes: clip.size, frames: count });
    if (refused) throw new MovingRefused(refused);
    const indexes = [
      ...new Set(sampleTimes(count, Math.min(SAMPLES, count)).map((at) => Math.floor(at))),
    ];
    const frames: ReturnType<typeof sample>[] = [];
    for (const frameIndex of indexes) {
      const { image } = await decoder.decode({ frameIndex });
      try {
        frames.push(sample(image, image.displayWidth, image.displayHeight));
      } finally {
        image.close();
      }
    }
    const { image } = await decoder.decode({
      frameIndex: indexes[posterIndex(frames.map((each) => each.brightness))]!,
    });
    try {
      const still = await createImageBitmap(image);
      try {
        return {
          poster: encodeWallpaper(still),
          pixels: together(frames.map((each) => each.pixels)),
        };
      } finally {
        still.close();
      }
    } finally {
      image.close();
    }
  } finally {
    decoder.close();
  }
}

/**
 * A file read as a moving wallpaper, within its limits; null for a file that isn't one (a PNG, a
 * JPEG, a WebP or GIF of one frame), which the still path reads. Throws `MovingRefused` with the
 * line for a file over a limit, and the usual error for one that can't be read.
 */
export async function readMoving(file: Blob): Promise<MovingRead | null> {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const kind = movingKindOf(head);
  if (!kind) return null;
  const clip = new Blob([file], { type: movingType(kind, head) });
  // A GIF or WebP of one frame is a still picture, whatever it is called or claims to be: the
  // still path reads it, within a still picture's limits and with its lines. Its frames are
  // counted a window at a time, before either limit, so no file is read whole for that.
  if (kind !== "video" && (await fileFrames(clip, kind, 2)) === 1) return null;
  const read = kind === "video" ? await readVideo(clip) : await readPicture(clip, clip.type);
  return read && { kind, clip, ...read };
}

/** What a moving wallpaper's check over a theme depends on, as the key it is kept by. */
export function checkKey(clip: string, theme: Paint) {
  const against = JSON.stringify([
    theme.light,
    theme.dark,
    theme.look?.depth,
    theme.look?.finish,
    framingOf(theme.layout),
  ]);
  return `${clip}:${sha256Hex(utf8Bytes(against))}`;
}

/** A moving wallpaper's step over a theme: the worst sampled frame's. Kept for the next load. */
async function checkLoop(clip: string, pixels: Uint8ClampedArray, theme: Paint) {
  const step = checkPixelsOverTheme(theme, pixels);
  await putCheck(checkKey(clip, theme), step).catch(() => {}); // Checked again next time.
  return step;
}

/** A moving wallpaper read, checked and kept: what a theme records of it. */
export async function saveMoving(read: MovingRead, theme: Paint, beforeWrite?: () => void) {
  const clip = await putClip(read.clip);
  const wallpaperContrast = await checkLoop(clip, read.pixels, theme);
  beforeWrite?.();
  return { wallpaper: await putPicture(read.poster), wallpaperMotion: clip, wallpaperContrast };
}

/** Storage is untrusted too: a missing, changed or unreadable clip is never played. */
export async function storedClip(id: string, wanted = () => true): Promise<Blob> {
  const clip = await getClip(id).catch(() => undefined);
  if (!wanted() || !(clip instanceof Blob)) throw new Error(RENDER_ERROR);
  const head = new Uint8Array(await clip.slice(0, 16).arrayBuffer());
  const kind = movingKindOf(head);
  if (
    !kind ||
    clip.size > (kind === "video" ? VIDEO_MAX_BYTES : PICTURE_MAX_BYTES) ||
    !wanted() ||
    (await wallpaperId(clip, wanted)) !== id
  )
    throw new Error(RENDER_ERROR);
  return new Blob([clip], { type: movingType(kind, head) });
}

/**
 * A moving wallpaper's step over a theme: the step kept for exactly this check, or, when there is
 * none, the loop checked again, and kept.
 */
export async function loopContrast(id: string, clip: Blob, theme: Paint): Promise<ArtContrast> {
  const kept = await getCheck(checkKey(id, theme)).catch(() => undefined);
  const step = ART_CONTRAST.find((each) => each === kept);
  if (step) return step;
  const read = await readMoving(clip);
  if (!read) throw new Error(RENDER_ERROR);
  return checkLoop(id, read.pixels, theme);
}
