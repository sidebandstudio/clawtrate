// A small picture of a picture file in the Library's rows, read with the same read that opens it
// in the reader. Only pictures, and only up to `THUMB_MAX_BYTES`: anything else, or a read that
// fails, keeps the row's icon. The picture lives only while its row does.
//
// The row's picture is a `data:` address, as the reader's is: the pages' policies admit that for
// pictures and not a `blob:` one. It is not the file itself: the file is decoded and drawn again
// as a square of at most `THUMB_EDGE` pixels a side, so a row holds a few kilobytes, never a
// whole picture of up to `THUMB_MAX_BYTES`.

import type { ClawtrateBridge } from "@clawtrate/core";
import { useEffect, useState, type ReactNode } from "react";
import { collect } from "./content.ts";

/** A picture past this size keeps its icon: its row would cost a whole read of it. */
export const THUMB_MAX_BYTES = 4 * 1024 * 1024;

/** The side of the square a row's picture is drawn in: three times its 32-pixel box. */
export const THUMB_EDGE = 96;

const PICTURE = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;

/** Whether a row of this name and size shows its picture. */
export const wantsThumb = (name: string, size: number | null) =>
  PICTURE.test(name) && size !== null && size > 0 && size <= THUMB_MAX_BYTES;

/**
 * The part of a picture its row shows, as the row's box shows it (`object-fit: cover`): the
 * largest centred square, drawn at `side` pixels, never larger than the picture is.
 */
export function thumbSquare(
  width: number,
  height: number,
  edge = THUMB_EDGE,
): { x: number; y: number; crop: number; side: number } {
  const crop = Math.min(width, height);
  return {
    x: Math.floor((width - crop) / 2),
    y: Math.floor((height - crop) / 2),
    crop,
    side: Math.max(1, Math.min(edge, crop)),
  };
}

/** The picture's bytes drawn again as a small square, as a `data:` address; null if it can't be. */
async function smallPicture(data: Uint8Array, mimeType: string): Promise<string | null> {
  if (typeof createImageBitmap !== "function") return null;
  const bitmap = await createImageBitmap(new Blob([data as BlobPart], { type: mimeType }));
  try {
    const { x, y, crop, side } = thumbSquare(bitmap.width, bitmap.height);
    if (crop < 1) return null;
    const canvas = document.createElement("canvas");
    canvas.width = side;
    canvas.height = side;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, x, y, crop, crop, 0, 0, side, side);
    return canvas.toDataURL("image/png");
  } finally {
    bitmap.close();
  }
}

export function TaskFileThumb({
  bridge,
  taskKey,
  path,
  version,
  fallback,
}: {
  bridge: ClawtrateBridge;
  taskKey: string;
  path: string;
  /** When the file last changed: a newer one is read again. */
  version: number | null;
  /** What the row shows until the picture is read, and if it can't be. */
  fallback: ReactNode;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    bridge
      .invoke({ type: "readTaskFile", key: taskKey, path })
      .then((read) => collect(bridge, read))
      .then((shown) =>
        shown.status === "content" && "data" in shown && shown.kind === "image"
          ? smallPicture(shown.data, shown.mimeType)
          : null,
      )
      // A version that can't be read or drawn leaves no earlier version's picture behind: the
      // row goes back to its icon.
      .then((made) => {
        if (live) setUrl(made);
      })
      .catch(() => {
        if (live) setUrl(null);
      });
    return () => {
      live = false;
    };
  }, [bridge, taskKey, path, version]);
  return url ? (
    <img className="file-thumb" src={url} alt="" draggable={false} onError={() => setUrl(null)} />
  ) : (
    fallback
  );
}
