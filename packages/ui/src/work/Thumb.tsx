// A small picture of a picture file in the Library's rows, read with the same read that opens it
// in the reader. Only pictures (and PDFs, below), and only up to `THUMB_MAX_BYTES`: anything
// else, or a read that fails, keeps the row's icon. The picture lives only while its row does.
//
// The row's picture is a `data:` address, as the reader's is: the pages' policies admit that for
// pictures and not a `blob:` one. It is not the file itself: the file is decoded and drawn again
// as a square of at most `THUMB_EDGE` pixels a side, so a row holds a few kilobytes, never a
// whole picture of up to `THUMB_MAX_BYTES`.
//
// A PDF's row shows its first page the same way, drawn by the reader's own PDF drawing
// (`openPdf`: its worker, its options, nothing run or fetched) and let go at once. Its covers are
// made one at a time, only for rows in view, and a page that takes longer than `COVER_DRAW_MS`
// to draw keeps the row's icon.

import type { ClawtrateBridge } from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { looksLikePdf } from "./artifact.ts";
import { collect } from "./content.ts";
import { openPdf, type PdfFile } from "./pdf.ts";

/** A picture past this size keeps its icon: its row would cost a whole read of it. */
export const THUMB_MAX_BYTES = 4 * 1024 * 1024;

/** The side of the square a row's picture is drawn in: three times its 32-pixel box. */
export const THUMB_EDGE = 96;

/** The longest a PDF's first page may take to draw for its row; past it, the row keeps its icon. */
export const COVER_DRAW_MS = 300;

const PICTURE = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;
const PDF = /\.pdf$/i;

/** Whether a row of this name shows its first page rather than itself. */
export const isPdfName = (name: string) => PDF.test(name);

/** Whether a row of this name and size shows its picture, or its first page for a PDF. */
export const wantsThumb = (name: string, size: number | null) =>
  (PICTURE.test(name) || PDF.test(name)) && size !== null && size > 0 && size <= THUMB_MAX_BYTES;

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

/**
 * Where a PDF page sits in its row's square: drawn so its shorter side fills the square, from its
 * top and centred across, as a row's box shows a picture. Null for a page with no usable size.
 */
export function coverPlace(
  width: number,
  height: number,
  edge = THUMB_EDGE,
): { side: number; scale: number; x: number } | null {
  if (!(width > 0 && height > 0) || !Number.isFinite(width * height)) return null;
  const scale = edge / Math.min(width, height);
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  return { side: edge, scale, x: -(width * scale - edge) / 2 };
}

/**
 * A PDF's first page drawn as a row's square, as a `data:` address; null if it can't be. The file
 * is closed, and its worker ended, whatever happens; `signal` stops it at any point, and a page
 * still drawing after `budget` milliseconds is given up.
 */
export async function pdfCover(
  bytes: Uint8Array,
  signal: AbortSignal,
  open: (bytes: Uint8Array, signal: AbortSignal) => Promise<PdfFile> = openPdf,
  budget = COVER_DRAW_MS,
): Promise<string | null> {
  const file = await open(bytes, signal);
  try {
    if (!(file.pages >= 1)) return null;
    const page = await file.page(1);
    if (signal.aborted) return null;
    const base = page.getViewport({ scale: 1 });
    const place = coverPlace(base.width, base.height);
    if (!place) return null;
    const canvas = document.createElement("canvas");
    canvas.width = place.side;
    canvas.height = place.side;
    const viewport = page.getViewport({ scale: place.scale, offsetX: place.x, offsetY: 0 });
    const task = page.render({ canvas, viewport, annotationMode: 0 });
    const stop = () => task.cancel();
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, budget);
    try {
      await task.promise;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
    return signal.aborted ? null : canvas.toDataURL("image/png");
  } finally {
    file.close();
  }
}

let coverLine: Promise<unknown> = Promise.resolve();

/** Covers are made one at a time, in the order their rows asked; a failed one lets the next go. */
export function oneCoverAtATime<T>(job: () => Promise<T>): Promise<T> {
  const turn = coverLine.then(job);
  coverLine = turn.then(
    () => {},
    () => {},
  );
  return turn;
}

/** What draws a PDF's bytes as its row's cover: a `data:` address, or null when it can't. */
type Cover = (bytes: Uint8Array, signal: AbortSignal) => Promise<string | null>;

export function TaskPdfCover({
  bridge,
  taskKey,
  path,
  version,
  fallback,
  cover = pdfCover,
  inView,
}: {
  bridge: ClawtrateBridge;
  taskKey: string;
  path: string;
  /** When the file last changed: a newer one is drawn again. */
  version: number | null;
  /** What the row shows until its cover is drawn, and if it can't be. */
  fallback: ReactNode;
  cover?: Cover;
  /** Whether the row is in view; watched on the row itself when not given. */
  inView?: boolean;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const slot = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = slot.current;
    if (inView !== undefined || !element || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver((entries) => {
      const last = entries.at(-1);
      if (last) setSeen(last.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [inView]);
  const shown = inView ?? seen;
  // The version whose cover the row has, drawn or given up on: scrolling back never draws it again.
  const done = useRef<{ version: number | null } | null>(null);
  useEffect(() => {
    if (!shown || (done.current && done.current.version === version)) return;
    const ending = new AbortController();
    const { signal } = ending;
    oneCoverAtATime(async () => {
      // A row that scrolled away or closed while it waited makes nothing.
      if (signal.aborted) return undefined;
      const read = await collect(
        bridge,
        await bridge.invoke({ type: "readTaskFile", key: taskKey, path }),
      );
      const data = "data" in read ? read.data : undefined;
      if (signal.aborted) return undefined;
      if (!data || data.length > THUMB_MAX_BYTES || !looksLikePdf(data)) return null;
      return cover(data, signal);
    })
      .catch(() => (signal.aborted ? undefined : null))
      .then((made) => {
        if (made === undefined || signal.aborted) return;
        done.current = { version };
        // A version that can't be drawn leaves no earlier version's cover behind.
        setUrl(made);
      });
    return () => ending.abort();
  }, [bridge, taskKey, path, version, shown, cover]);
  return (
    <span className="file-cover" ref={slot}>
      {url ? (
        <img
          className="file-thumb"
          src={url}
          alt=""
          draggable={false}
          onError={() => setUrl(null)}
        />
      ) : (
        fallback
      )}
    </span>
  );
}
