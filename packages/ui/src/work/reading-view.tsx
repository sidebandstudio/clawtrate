// The reading view of an open file (F-307), for the reader of a handed-over file and the reader of
// a file opened from the Library: its strip of pages, the page on screen, where the conversation's
// composer floats over it, what that composer asks about, and where focus goes as it opens and
// closes. Its bar is `ReadingBar`.

import type { ClawtrateBridge } from "@clawtrate/core";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { CollapseIcon, ExpandIcon } from "../icons.tsx";
import type { PdfZoom } from "./PdfPages.tsx";
import { currentReadingAsk, setReadingAsk } from "./reading-ask.ts";

/** The file drawn: which it is, and what goes with a question about it. Kept while it is the same. */
export type ReadingFile = { key: string; name: string; type: string; data: Uint8Array };

export function useReadingView({
  bridge,
  wide,
  onWide,
  rootRef,
  bodyRef,
  place,
  file,
  paged,
}: {
  bridge: ClawtrateBridge;
  wide: boolean;
  /** `asked` when a question about the file was just sent from the reading view. */
  onWide: (wide: boolean, asked?: boolean) => void;
  rootRef: RefObject<HTMLElement | null>;
  bodyRef: RefObject<HTMLElement | null>;
  /** The conversation whose composer asks about the file; null for none. */
  place: { gatewayId: string | null; taskKey: string } | null;
  /** Null while nothing is drawn. */
  file: ReadingFile | null;
  /** A kind with pages: the composer's chip names the page on screen. */
  paged: boolean;
}): {
  /** What the PDF viewer draws in the reading view; null beside the conversation. */
  pages: NonNullable<PdfZoom["reading"]> | null;
  onPage: (page: number) => void;
  /** Where the composer floats. */
  composerSlot: (node: HTMLElement | null) => void;
  /** Escape in the reader: closes the strip of pages first, then gives the window back. */
  onEscape: (event: React.KeyboardEvent) => void;
} {
  // The strip of pages, closed at first; the page on screen, for the composer's chip.
  const [stripOpen, setStripOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  if (!wide && stripOpen) setStripOpen(false);
  const pages = useMemo(
    () => (wide ? { stripOpen, onCount: () => setStripOpen((open) => !open) } : null),
    [wide, stripOpen],
  );

  // The reading view's ask for the chat's composer: this file, the page on screen for a kind with
  // pages, and the file handed to the host as a chosen file is when a message goes.
  const gatewayId = place?.gatewayId ?? null;
  const taskKey = place?.taskKey ?? null;
  useEffect(() => {
    if (!wide || !file || taskKey === null) {
      setReadingAsk(null);
      return;
    }
    const now = currentReadingAsk();
    setReadingAsk({
      gatewayId,
      taskKey,
      page: paged ? page + 1 : null,
      chip: now && now.taskKey === taskKey ? now.chip : true,
      file: { key: file.key, name: file.name, type: file.type, bytes: file.data.byteLength },
      attach: () =>
        bridge.attach({ name: file.name, type: file.type, data: file.data.slice().buffer }),
      onSent: () => onWide(false, true),
      slot,
    });
  }, [wide, file, paged, page, taskKey, gatewayId, bridge, onWide, slot]);
  useEffect(() => () => setReadingAsk(null), []);
  // The view's file has focus when it shows with none (its opener has gone, and a step to the next
  // file is a new reader), so its keys, Escape among them, work at once: the reader while the file
  // loads, then the file.
  useEffect(() => {
    if (!wide) return;
    const at = document.activeElement;
    if (!at || at === document.body || at === rootRef.current)
      (bodyRef.current ?? rootRef.current)?.focus({ preventScroll: true });
  }, [wide, file, rootRef, bodyRef]);
  // Closing the view returns to the pane, with focus on what opened it.
  const wasWide = useRef(wide);
  useEffect(() => {
    if (wasWide.current && !wide) {
      const opener = rootRef.current?.querySelector<HTMLElement>('[data-testid="artifact-wide"]');
      const lost = document.activeElement === document.body || !document.activeElement;
      if (opener && (lost || rootRef.current?.contains(document.activeElement)))
        opener.focus({ preventScroll: true });
    }
    wasWide.current = wide;
  }, [wide, rootRef]);

  return {
    pages,
    onPage: setPage,
    composerSlot: setSlot,
    onEscape: (event) => {
      if (event.key !== "Escape" || !wide) return;
      event.preventDefault();
      event.stopPropagation();
      if (stripOpen) setStripOpen(false);
      else onWide(false);
    },
  };
}

/** The head's button for the whole window: opens the reading view. */
export function WideButton({ wide, onWide }: { wide: boolean; onWide: (wide: boolean) => void }) {
  const name = wide ? "Show beside the conversation" : "Show in the whole window";
  return (
    <button
      type="button"
      className="icon-button"
      data-variant="quiet"
      aria-label={name}
      aria-pressed={wide}
      title={wide ? `${name} (Esc)` : name}
      onClick={() => onWide(!wide)}
      data-testid="artifact-wide"
    >
      {wide ? <CollapseIcon /> : <ExpandIcon />}
    </button>
  );
}
