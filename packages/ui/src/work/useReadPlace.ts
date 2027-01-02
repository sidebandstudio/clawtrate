// A file opens where it was read last in this session (F-634): the line or block
// that was at the top is at the top again, also in a wider or narrower pane, in
// the view last chosen. One hook for the reader of a handed-over file and the
// reader of a workspace file. A file whose content is not the content its place
// was kept for opens at its start; a file read for the first time too.

import type { ClawtrateBridge } from "@clawtrate/core";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ArtifactRequest } from "./ArtifactReader.tsx";
import { taskFileKey } from "./files-format.ts";
import type { ReaderSource } from "./Reader.tsx";
import {
  dropPlace,
  handedFileKey,
  keepCells,
  type KeptCells,
  type KeptPlace,
  keepRead,
  keptCells,
  keptPlace,
  type PlaceWhere,
  type ShownAs,
  type Top,
} from "./read-places.ts";

/** What a place is measured by: a line of code or text, a block of a rendered document, a diff line. */
// Keep one level of blocks, in reading order. A code sample in Markdown already belongs to
// its block. An open Word comment is temporary and must not renumber the blocks below it.
const MARKS =
  ".code-line:not(.md *), .reader-preview > .md:not(.docx) > *, .reader-preview .docx-sheet > :not(.docx-comment), .diff-line";

const marksOf = (body: HTMLElement) => body.querySelectorAll<HTMLElement>(MARKS);

/** The pane's scroller, which holds the reader. */
const scrollerOf = (body: HTMLElement) => body.closest<HTMLElement>(".work-sections");

/**
 * How much of the scroller's top the reader's held title row covers, or the bar that takes its
 * place in the whole window: the first line a person sees is under it. The two differ in height.
 */
function heldTop(body: HTMLElement, scroller: HTMLElement): number {
  const row = body
    .closest(".reader")
    ?.querySelector<HTMLElement>(":scope > :is(.files-head, .reading-bar)");
  return parseFloat(getComputedStyle(scroller).paddingTop || "0") + (row?.offsetHeight ?? 0);
}

/** The room the file is laid out in: the body's width and the scroller's height. */
const roomOf = (body: HTMLElement, scroller: HTMLElement) =>
  `${body.clientWidth} ${scroller.clientHeight}`;

/** Whether the body is drawn: not while another tab of the pane is shown. */
const drawn = (body: HTMLElement) => body.getClientRects().length > 0;

/**
 * The line or block at the top of the scroller now, under the `held` pixels covered there; null at
 * the start, or with none to measure.
 */
export function topOf(
  body: HTMLElement,
  scroller: HTMLElement,
  marks = marksOf(body),
  held = 0,
): Top | null {
  if (scroller.scrollTop <= 0) return null;
  const edge = scroller.getBoundingClientRect().top + held;
  // Measure only the path to the first block ending below the edge. Even a single Word
  // sheet can hold thousands of paragraphs when the file has no explicit page breaks.
  let at = 0;
  let end = marks.length;
  while (at < end) {
    const mid = Math.floor((at + end) / 2);
    if (marks[mid]!.getBoundingClientRect().bottom <= edge) at = mid + 1;
    else end = mid;
  }
  const box = marks[at]?.getBoundingClientRect();
  if (!box) {
    // At the end of a file its last block can be all under the title row.
    const last = marks.length - 1;
    const bottom = marks[last]?.getBoundingClientRect().bottom ?? -Infinity;
    return bottom > edge - held ? { at: last, within: 1, gap: bottom - edge } : null;
  }
  // One that starts under the title row keeps its start where it is, as one below the row does.
  if (box.top > edge - held) return { at, within: 0, gap: box.top - edge };
  const within = box.height > 0 ? (edge - box.top) / box.height : 0;
  return { at, within: Math.min(1, Math.max(0, within)) };
}

/** Scroll so `top`'s line or block is at the top of the scroller again, under what is `held`. */
export function scrollToTop(
  body: HTMLElement,
  scroller: HTMLElement,
  top: Top,
  marks = marksOf(body),
  held = 0,
) {
  const mark = marks[top.at];
  if (!mark) return;
  const box = mark.getBoundingClientRect();
  scroller.scrollTop +=
    box.top -
    (scroller.getBoundingClientRect().top + held) +
    top.within * box.height -
    (top.gap ?? 0);
}

/** The pane back at the file's start, as a file read for the first time opens. */
const toStart = (scroller: HTMLElement) => scroller.scrollTo({ top: 0, behavior: "instant" });

/**
 * What a read of `version` does to the place: the first read restores the place kept for this
 * very content, or starts at the beginning when the place was kept for other content; any later
 * read of other content (the file changed, in view or behind another tab) starts again.
 */
export function contentStep(
  kept: KeptPlace | null,
  seen: string | null,
  version: string,
): "restore" | "start" | "same" {
  if (seen === null) return kept === null ? "same" : kept.version === version ? "restore" : "start";
  return seen === version ? "same" : "start";
}

/**
 * The reader's view, as `useState` gives it, kept with the file's place for `where`. `asked` is a
 * view the person asked for in opening the file (a step's Open file): it wins over the kept one.
 * `version` is the content's (a hash, a size), null until it is read.
 */
export function useReadPlace<V extends string | null>(
  where: PlaceWhere | null,
  fallback: V,
  asked: V | null,
  version: string | null,
  bodyRef: React.RefObject<HTMLElement | null>,
): [V, (view: V) => void] {
  // Read once, as the reader opens: the reader is keyed by its file.
  const [kept] = useState(() => (where ? keptPlace(where) : null));
  const [view, setViewNow] = useState<V>(() => asked ?? (kept?.view as V | null) ?? fallback);
  const top = useRef<Top | null>(null);
  /** The content read last, and whether the pane is still to go back to the file's start. */
  const seen = useRef<string | null>(null);
  const restart = useRef(false);
  const whereRef = useRef(where);
  const now = useRef({ view, version });
  useLayoutEffect(() => {
    now.current = { view, version };
  });

  const keep = useCallback(() => {
    const at = whereRef.current;
    const { view, version } = now.current;
    if (at === null || version === null) return;
    // A PDF's page and a zoom are the viewer's to keep; they stay for the same content.
    keepRead(at, { version, view, top: top.current });
  }, []);

  // Each time content is read: a place is used only for the content it was kept for.
  useLayoutEffect(() => {
    if (version === null) return;
    const first = seen.current === null;
    const step = contentStep(kept, seen.current, version);
    seen.current = version;
    if (step === "restore" && kept) {
      if (kept.view === view) top.current = kept.top;
    } else if (step === "start") {
      if (whereRef.current) dropPlace(whereRef.current);
      top.current = null;
      restart.current = !first;
      now.current = { ...now.current, view: asked ?? fallback };
      setViewNow(asked ?? fallback);
    }
    if (step !== "same" || first) keep();
  }, [version, view, kept, asked, fallback, keep]);

  // While the body is drawn: its top is kept as the person scrolls, and put back whenever the body
  // is drawn again or changes size (another tab of the pane and back, a wider or narrower pane).
  const read = version !== null;
  useLayoutEffect(() => {
    const body = read ? bodyRef.current : null;
    const scroller = body && scrollerOf(body);
    if (!body || !scroller) return;
    // Reuse the list between scroll events. Positions stay live across reflow, and a
    // change to the document (for example, revealing more lines) replaces the list.
    let marks: ReturnType<typeof marksOf> | undefined;
    const blocks = () => (marks ??= marksOf(body));
    const changed = new MutationObserver(() => {
      marks = undefined;
    });
    changed.observe(body, { childList: true, subtree: true });
    /** Where `settle` last scrolled to: the scroll it makes there is the pane's, not the person's. */
    let settled = -1;
    /** The room the place was last put back or measured in. */
    let room = roomOf(body, scroller);
    /** Back to the place: the kept top, or the file's start once its content changed. */
    const settle = () => {
      if (!drawn(body)) return;
      room = roomOf(body, scroller);
      if (restart.current) {
        restart.current = false;
        toStart(scroller);
      } else if (top.current)
        scrollToTop(body, scroller, top.current, blocks(), heldTop(body, scroller));
      settled = scroller.scrollTop;
    };
    settle();
    let frame = 0;
    const onScroll = () => {
      // Measured, settle's own scroll would hold back the next resize's settle, and a pane that
      // goes on changing size (opening, closing) would keep the block its new layout put at the top.
      if (scroller.scrollTop === settled) return;
      settled = -1;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!drawn(body)) return;
        // Going to the whole window and back, the browser moves a scroll that no longer fits.
        // That is the new room's scroll, not the person's: the place is still the one kept.
        if (room !== roomOf(body, scroller)) return settle();
        top.current = topOf(body, scroller, blocks(), heldTop(body, scroller));
        keep();
      });
    };
    const resized = new ResizeObserver(() => {
      // A scroll and a resize can arrive together, for example when a Word
      // comment closes and returns to its number. Don't undo the new position
      // while its measurement is still waiting for the next frame.
      if (!frame) settle();
    });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    resized.observe(body);
    resized.observe(scroller);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
      resized.disconnect();
      changed.disconnect();
    };
  }, [read, view, version, bodyRef, keep]);

  const setView = useCallback(
    (next: V) => {
      // Another view is another layout: it opens at its start.
      top.current = null;
      now.current = { ...now.current, view: next };
      keep();
      setViewNow(next);
    },
    [keep],
  );
  return [view, setView];
}

/** Where a handed-over file's place is kept: the gateway and the task it was opened on. */
export const artifactWhere = (request: ArtifactRequest): PlaceWhere => ({
  gateway: { target: request.openedOn.target, gatewayId: request.openedOn.gatewayId },
  taskKey: request.taskKey,
  fileKey: handedFileKey(request.file),
});

/** Where a workspace file's place is kept: the gateway it is read on now, its task and its path. */
export function fileWhere(
  connection: { target: number; gatewayId: string | null },
  source: ReaderSource,
): PlaceWhere | null {
  const { target, gatewayId } = connection;
  const taskKey = source.key ?? (source.kind === "workspace" ? `bot:${source.botId}` : null);
  if (taskKey === null) return null;
  const fileKey =
    source.kind === "task" ? taskFileKey(source) : `workspace:${source.botId}:${source.path}`;
  return { gateway: { target, gatewayId }, taskKey, fileKey };
}

/** `fileWhere` for the connection as the reader opens: the reader is keyed by its file. */
export function useFileWhere(bridge: ClawtrateBridge, source: ReaderSource): PlaceWhere | null {
  const [where] = useState(() => fileWhere(bridge.getState().connection, source));
  return where;
}

/**
 * What a reader gives the tables it draws (`KeptRange`): the selected cells kept with the file's
 * place as they change, for this content (#3864), each sheet its own, so the file opens again, or in
 * the whole window, with them selected. The order and filter of each table outlive one drawing of it
 * (Source, then Preview, or another sheet and back), but not the file's closing (#1504).
 */
export function useKeptRange(where: PlaceWhere | null, version: string | null) {
  const [shownAs] = useState(() => new Map<string | null, ShownAs>());
  return useMemo(
    () =>
      version === null
        ? null
        : {
            shownAs: (sheet: string | null) => shownAs.get(sheet) ?? null,
            showAs: (sheet: string | null, now: ShownAs) => void shownAs.set(sheet, now),
            kept: (sheet: string | null) => where && keptCells(where, version, sheet),
            keep: (sheet: string | null, cells: KeptCells | null) => {
              if (where) keepCells(where, version, sheet, cells);
            },
          },
    [version, where, shownAs],
  );
}
