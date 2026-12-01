// A file opens where it was read last in this session (F-634): the line or block
// that was at the top is at the top again, also in a wider or narrower pane, in
// the view last chosen. One hook for the reader of a handed-over file and the
// reader of a workspace file. A file whose content is not the content its place
// was kept for opens at its start; a file read for the first time too.

import type { ClawtrateBridge } from "@clawtrate/core";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ArtifactRequest } from "./ArtifactReader.tsx";
import type { ReaderSource } from "./Reader.tsx";
import {
  dropPlace,
  handedFileKey,
  keepPlace,
  keptPage,
  keptPlace,
  type PlaceWhere,
  type Top,
} from "./read-places.ts";

/** What a place is measured by: a line of code or text, a block of a rendered document, a diff line. */
const MARKS = ".code-line, .reader-preview > .md > *, .diff-line";

/** The pane's scroller, which holds the reader. */
const scrollerOf = (body: HTMLElement) => body.closest<HTMLElement>(".work-sections");

/** Whether the body is drawn: not while another tab of the pane is shown. */
const drawn = (body: HTMLElement) => body.getClientRects().length > 0;

/** The line or block at the top of the scroller now; null at the start, or with none to measure. */
export function topOf(body: HTMLElement, scroller: HTMLElement): Top | null {
  if (scroller.scrollTop <= 0) return null;
  const edge = scroller.getBoundingClientRect().top;
  const marks = body.querySelectorAll<HTMLElement>(MARKS);
  for (let at = 0; at < marks.length; at += 1) {
    const box = marks[at]!.getBoundingClientRect();
    if (box.bottom <= edge) continue;
    const within = box.height > 0 ? (edge - box.top) / box.height : 0;
    return { at, within: Math.min(1, Math.max(0, within)) };
  }
  return null;
}

/** Scroll so `top`'s line or block is at the top of the scroller again. */
export function scrollToTop(body: HTMLElement, scroller: HTMLElement, top: Top) {
  const mark = body.querySelectorAll<HTMLElement>(MARKS)[top.at];
  if (!mark) return;
  const box = mark.getBoundingClientRect();
  scroller.scrollTop += box.top - scroller.getBoundingClientRect().top + top.within * box.height;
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
  const checked = useRef(false);
  const whereRef = useRef(where);
  const now = useRef({ view, version });
  useLayoutEffect(() => {
    now.current = { view, version };
  });

  const keep = useCallback(() => {
    const at = whereRef.current;
    const { view, version } = now.current;
    if (at === null || version === null) return;
    // A PDF's page is the viewer's to keep; it stays with the place for the same content.
    const page = keptPage(at, version);
    keepPlace(at, { version, view, top: top.current, ...(page ? { page } : {}) });
  }, []);

  // Once the content is read: its place is used only for the content it was kept for.
  useLayoutEffect(() => {
    if (checked.current || version === null) return;
    checked.current = true;
    if (kept && kept.version === version) {
      if (kept.view === view) top.current = kept.top;
    } else if (kept && whereRef.current) {
      dropPlace(whereRef.current);
      now.current = { ...now.current, view: asked ?? fallback };
      setViewNow(asked ?? fallback);
    }
    keep();
  }, [version, view, kept, asked, fallback, keep]);

  // While the body is drawn: its top is kept as the person scrolls, and put back whenever the body
  // is drawn again or changes size (another tab of the pane and back, a wider or narrower pane).
  const read = version !== null;
  useLayoutEffect(() => {
    const body = read ? bodyRef.current : null;
    const scroller = body && scrollerOf(body);
    if (!body || !scroller) return;
    if (drawn(body) && top.current) scrollToTop(body, scroller, top.current);
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!drawn(body)) return;
        top.current = topOf(body, scroller);
        keep();
      });
    };
    const resized = new ResizeObserver(() => {
      if (drawn(body) && top.current) scrollToTop(body, scroller, top.current);
    });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    resized.observe(body);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
      resized.disconnect();
    };
  }, [read, view, bodyRef, keep]);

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
export function useFileWhere(bridge: ClawtrateBridge, source: ReaderSource): PlaceWhere | null {
  const [where] = useState<PlaceWhere | null>(() => {
    const { target, gatewayId } = bridge.getState().connection;
    const taskKey = source.key ?? (source.kind === "workspace" ? `bot:${source.botId}` : null);
    if (taskKey === null) return null;
    const fileKey =
      source.kind === "task" ? `task:${source.path}` : `workspace:${source.botId}:${source.path}`;
    return { gateway: { target, gatewayId }, taskKey, fileKey };
  });
  return where;
}
