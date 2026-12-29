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
//
// A Word file's row shows its first page too (#3063), on the same terms: read whole up to
// `THUMB_MAX_BYTES`, one at a time, only in view, its icon whenever it can't be drawn. Its page is
// the preview's own sheet drawing at the row's size (`WordFaceView`), not a picture of it.
//
// A picture or cover made is kept for its connection while the app runs, by its task, path and
// version: a row drawn again (pinned into the Library's Pinned section, or back out of it) shows
// the one already made rather than reading the file again.

import type { ChatFile, ClawtrateBridge } from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { screenStamp, shownStamp } from "../stamp.ts";
import { looksLikePdf, looksLikeZip } from "./artifact.ts";
import { collect, collectBytes } from "./content.ts";
import { wordCover, WordFaceView, type WordFace } from "./docx/DocxCover.tsx";
import { openPdf, type PdfFile } from "./pdf.ts";

/** A picture past this size keeps its icon: its row would cost a whole read of it. */
export const THUMB_MAX_BYTES = 4 * 1024 * 1024;

/** The side of the square a row's picture is drawn in: three times its 32-pixel box. */
export const THUMB_EDGE = 96;

/** The longest a PDF's first page may take to draw for its row; past it, the row keeps its icon. */
export const COVER_DRAW_MS = 300;

const PICTURE = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;
const PDF = /\.pdf$/i;
const WORD = /\.(docx|docm)$/i;

/** Whether a row of this name shows its first page rather than itself. */
export const isPdfName = (name: string) => PDF.test(name);

/** Whether a row of this name is a Word file's, which shows its first page too. */
export const isWordName = (name: string) => WORD.test(name);

/** Whether a row of this name and size shows its picture, or a PDF's or Word file's first page. */
export const wantsThumb = (name: string, size: number | null) =>
  (PICTURE.test(name) || PDF.test(name) || WORD.test(name)) &&
  size !== null &&
  size > 0 &&
  size <= THUMB_MAX_BYTES;

/**
 * The format a document sent in several (#3324) draws its one cover from: its PDF, whose first page
 * is drawn exactly, else its Word file; none when it has neither.
 */
export function coverFormat<T extends { name: string }>(files: readonly T[]): T | undefined {
  return files.find((file) => isPdfName(file.name)) ?? files.find((file) => isWordName(file.name));
}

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
  const key = madeKey(taskKey, path, version);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (madeThumb(bridge, key)) return;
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
        if (!live) return;
        if (made) keepThumb(bridge, key, made);
        setUrl(made);
      })
      .catch(() => {
        if (live) setUrl(null);
      });
    return () => {
      live = false;
    };
  }, [bridge, key, taskKey, path]);
  // One already made for this version shows at once.
  const made = madeThumb(bridge, key);
  const picture = typeof made === "string" ? made : url;
  return picture ? (
    <img
      className="file-thumb"
      src={picture}
      alt=""
      draggable={false}
      onError={() => {
        forgetThumb(bridge, key);
        setUrl(null);
      }}
    />
  ) : (
    fallback
  );
}

/** A picture or PDF's cover as a `data:` address, or a Word file's first page to draw. */
type Face = string | WordFace;

/** Pictures and covers made, per connection, by task, path and version: at most `MAX_MADE`. */
const MAX_MADE = 64;
const madeOn = new WeakMap<ClawtrateBridge, Map<string, Face>>();
const madeKey = (taskKey: string, path: string, version: number | null, sent = false) =>
  `${sent ? "sent" : "task"}:${taskKey}\n${path}\n${version ?? ""}`;

/** An explicit Refresh checks the files on disk even if this task's event times
 * haven't moved. Sent copies are immutable and have separate keys. */
export function forgetTaskThumbs(bridge: ClawtrateBridge, taskKey: string) {
  const made = madeOn.get(bridge);
  if (!made) return;
  const prefix = `task:${taskKey}\n`;
  for (const key of made.keys()) if (key.startsWith(prefix)) made.delete(key);
}

/** A picture or cover already made for this file's version, or null. */
function madeThumb(bridge: ClawtrateBridge, key: string): Face | null {
  return madeOn.get(bridge)?.get(key) ?? null;
}

/** Forget one that can't be shown after all. */
function forgetThumb(bridge: ClawtrateBridge, key: string): void {
  madeOn.get(bridge)?.delete(key);
}

function keepThumb(bridge: ClawtrateBridge, key: string, face: Face): void {
  let made = madeOn.get(bridge);
  if (!made) madeOn.set(bridge, (made = new Map()));
  made.delete(key);
  made.set(key, face);
  while (made.size > MAX_MADE) made.delete(made.keys().next().value!);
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

/** The width a document's cover is drawn at: three times its 60-pixel jacket. */
export const JACKET_EDGE = 180;

/**
 * A PDF's first page drawn as a row's square, as a `data:` address; null if it can't be. The file
 * is closed, and its worker ended, whatever happens; `signal` stops it at any point, and a page
 * still drawing after `budget` milliseconds is given up. `whole` draws the whole page, `edge`
 * pixels wide, for a document's cover.
 */
export async function pdfCover(
  bytes: Uint8Array,
  signal: AbortSignal,
  open: (bytes: Uint8Array, signal: AbortSignal) => Promise<PdfFile> = openPdf,
  budget = COVER_DRAW_MS,
  whole = false,
): Promise<string | null> {
  const file = await open(bytes, signal);
  try {
    if (!(file.pages >= 1)) return null;
    const page = await file.page(1);
    if (signal.aborted) return null;
    const base = page.getViewport({ scale: 1 });
    const place = whole
      ? coverPlace(base.width, base.width, JACKET_EDGE)
      : coverPlace(base.width, base.height);
    if (!place) return null;
    const canvas = document.createElement("canvas");
    canvas.width = place.side;
    canvas.height = whole ? Math.max(1, Math.round(base.height * place.scale)) : place.side;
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

/**
 * What draws a file's bytes as its row's cover: a `data:` address, or a Word file's first page to
 * draw; null when it can't.
 */
type Cover = (bytes: Uint8Array, signal: AbortSignal) => Promise<Face | null>;

/** The bytes a cover is drawn from: a PDF's, unless the row says otherwise (a Word file's zip). */
type Accepts = (bytes: Uint8Array) => boolean;

export function TaskPdfCover({
  bridge,
  taskKey,
  path,
  version,
  fallback,
  cover = pdfCover,
  accepts = looksLikePdf,
  inView,
  read,
}: {
  bridge: ClawtrateBridge;
  taskKey: string;
  path: string;
  /** When the file last changed: a newer one is drawn again. */
  version: number | null;
  /** What the row shows until its cover is drawn, and if it can't be. */
  fallback: ReactNode;
  cover?: Cover;
  /** Whether the bytes read are the kind `cover` draws; when not, the row keeps its icon. */
  accepts?: Accepts;
  /** Whether the row is in view; watched on the row itself when not given. */
  inView?: boolean;
  /** The file's bytes, when they aren't the task's file at `path` (a file sent in chat). */
  read?: () => Promise<Uint8Array | undefined>;
}) {
  const key = madeKey(taskKey, path, version, read !== undefined);
  const reader = useRef(read);
  reader.current = read;
  const [url, setUrl] = useState<Face | null>(null);
  // Whether its cover was drawn or given up on, once it was tried: `data-cover` says so.
  const [settled, setSettled] = useState<"drawn" | "icon" | null>(null);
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
    if (madeThumb(bridge, key)) return;
    if (!shown || (done.current && done.current.version === version)) return;
    const ending = new AbortController();
    const { signal } = ending;
    oneCoverAtATime(async () => {
      // A row that scrolled away or closed while it waited makes nothing.
      if (signal.aborted) return undefined;
      let data: Uint8Array | undefined;
      if (reader.current) data = await reader.current();
      else {
        const read = await collect(
          bridge,
          await bridge.invoke({ type: "readTaskFile", key: taskKey, path }),
        );
        data = "data" in read ? read.data : undefined;
      }
      if (signal.aborted) return undefined;
      if (!data || data.length > THUMB_MAX_BYTES || !accepts(data)) return null;
      return cover(data, signal);
    })
      .catch(() => (signal.aborted ? undefined : null))
      .then((made) => {
        if (made === undefined || signal.aborted) return;
        done.current = { version };
        if (made) keepThumb(bridge, key, made);
        // A version that can't be drawn leaves no earlier version's cover behind.
        setUrl(made);
        setSettled(made ? "drawn" : "icon");
      });
    return () => ending.abort();
  }, [bridge, key, taskKey, path, version, shown, cover, accepts]);
  // One already made for this version shows at once.
  const picture = madeThumb(bridge, key) ?? url;
  return (
    <span className="file-cover" ref={slot} data-cover={picture ? "drawn" : (settled ?? undefined)}>
      {picture && typeof picture !== "string" ? (
        <WordFaceView face={picture} />
      ) : picture ? (
        <img
          className="file-thumb"
          src={picture}
          alt=""
          draggable={false}
          onError={() => {
            forgetThumb(bridge, key);
            setUrl(null);
          }}
        />
      ) : (
        fallback
      )}
    </span>
  );
}

/** A PDF the bot sent in chat, read as the reader reads it, on the connection drawn now. */
async function sentBytes(
  bridge: ClawtrateBridge,
  taskKey: string,
  artifactId: string,
): Promise<Uint8Array | undefined> {
  const stamp = await screenStamp(bridge, shownStamp(bridge.getState().connection));
  const read = await bridge.invoke({ type: "readChatFile", key: taskKey, artifactId, stamp });
  if (read.status !== "content") return undefined;
  const data = await collectBytes(bridge, read.transfer, read.bytes);
  return data instanceof Uint8Array ? data : undefined;
}

const jacketCover: Cover = (bytes, signal) => pdfCover(bytes, signal, openPdf, COVER_DRAW_MS, true);

/** A Word file's row: its first page, read as the preview reads it, from its zip. */
export function TaskWordCover(
  props: Omit<Parameters<typeof TaskPdfCover>[0], "cover" | "accepts">,
) {
  return <TaskPdfCover {...props} cover={wordCover} accepts={looksLikeZip} />;
}

/**
 * A document's cover: the first page of `file`, a PDF drawn whole or a Word file's first sheet;
 * its kind's icon until then.
 */
export function SentCover({
  bridge,
  taskKey,
  file,
  fallback,
}: {
  bridge: ClawtrateBridge;
  taskKey: string;
  file: ChatFile;
  fallback: ReactNode;
}) {
  const id = file.artifactId;
  const word = isWordName(file.name);
  if (id === null || !(word || isPdfName(file.name)) || !wantsThumb(file.name, file.sizeBytes))
    return <span className="file-cover">{fallback}</span>;
  return (
    <TaskPdfCover
      bridge={bridge}
      taskKey={taskKey}
      path={`sent:${id}`}
      version={null}
      fallback={fallback}
      cover={word ? wordCover : jacketCover}
      accepts={word ? looksLikeZip : looksLikePdf}
      read={() => sentBytes(bridge, taskKey, id)}
    />
  );
}
