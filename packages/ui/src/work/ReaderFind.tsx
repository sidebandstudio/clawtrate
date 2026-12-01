// Find and Wrap lines in the reader of a file a bot handed over (F-629, F-630): the button in the
// reader's head, ⌘F (Ctrl+F) while focus is in the reader, the Find bar over the text, and Wrap
// lines for code and plain text. What finds and marks is in `reader-find.ts`.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, CloseIcon, SearchIcon } from "../icons.tsx";
import type { ArtifactPhase } from "./ArtifactReader.tsx";
import {
  bringIntoView,
  findCount,
  findMatches,
  findScope,
  isFindKey,
  PART_SHOWN,
  useWrapLines,
  type Found,
} from "./reader-find.ts";
import "./reader-find.css";

/** The reader's own highlights: apart from the conversation's, so each Find clears only its own. */
export const MARKS = "clawtrate-reader-find";
export const CURRENT_MARK = "clawtrate-reader-find-current";

type Highlights = { set(name: string, value: unknown): void; delete(name: string): void };
const highlights = (): Highlights | null =>
  (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights ?? null;
const HighlightClass = (
  globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }
).Highlight;

const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");

/** What the reader shows of Find and Wrap lines for the file open now. */
export type ReaderTools = {
  /** The Find button for the reader's head; null when nothing drawn can be found. */
  button: ReactNode;
  /** Wrap lines and the Find bar, over the text; null when neither applies. */
  bar: ReactNode;
  /** Whether the lines drawn wrap. */
  wrap: boolean;
  /** ⌘F (Ctrl+F) inside the reader: true when Find took it. */
  onKeyDown: (event: KeyboardEvent) => boolean;
  /** Opens Find, as the button does (the head's "More" menu has it when the button folds). */
  start: () => void;
  /** A PDF's Find, whose bar the viewer draws: whether it is open, its field, and closing it. */
  pdf: PdfFindControl | null;
};

/** What a PDF viewer needs of the reader's Find to draw its own bar (`PdfPages`). */
export type PdfFindControl = {
  open: boolean;
  fieldRef: RefObject<HTMLInputElement | null>;
  onClose: () => void;
};

export function useReaderTools({
  content,
  view,
  name,
  bodyRef,
}: {
  content: Extract<ArtifactPhase, { status: "content" }> | null;
  view: "preview" | "source";
  name: string;
  bodyRef: RefObject<HTMLDivElement | null>;
}): ReaderTools {
  // A PDF's text is searched by its viewer, over every page (`pdf-find.ts`).
  const pdf = content?.body === "pdf";
  const scope = pdf ? { partial: false, lines: null } : findScope(content, view, name);
  const [wrap, setWrap] = useWrapLines(scope?.lines ?? null);
  const [open, setOpen] = useState(false);
  const finding = open && scope !== null;
  const opener = useRef<HTMLElement | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const start = useCallback(() => {
    if (!finding) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    }
    setOpen(true);
    // Opened again while open: the field takes focus with its words selected.
    requestAnimationFrame(() => fieldRef.current?.select());
  }, [finding]);

  const close = useCallback(() => {
    setOpen(false);
    const back = opener.current;
    opener.current = null;
    requestAnimationFrame(() => {
      if (back?.isConnected) back.focus();
      else (buttonRef.current ?? bodyRef.current)?.focus();
    });
  }, [bodyRef]);

  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (!scope || !isFindKey(event, isMac())) return false;
    // The reader's own: the conversation's Find, which takes the key elsewhere, never sees it.
    event.preventDefault();
    event.stopPropagation();
    start();
    return true;
  };

  const shortcut = isMac() ? "⌘F" : "Ctrl+F";
  const button = scope && (
    <button
      ref={buttonRef}
      type="button"
      className="icon-button"
      data-variant="quiet"
      aria-label="Find in this file"
      title={`Find (${shortcut})`}
      onClick={start}
    >
      <SearchIcon />
    </button>
  );

  const bar = !pdf && scope && (scope.lines !== null || finding) && (
    <>
      {scope.lines !== null && (
        <button
          type="button"
          className="link-button reader-wrap"
          aria-pressed={wrap}
          onClick={() => setWrap(!wrap)}
        >
          <span className="reader-wrap-box">{wrap && <CheckIcon />}</span>
          Wrap lines
        </button>
      )}
      {finding && (
        <ReaderFindBar
          bodyRef={bodyRef}
          fieldRef={fieldRef}
          partial={scope.partial}
          layout={`${view}:${wrap}`}
          onClose={close}
        />
      )}
    </>
  );

  return {
    button,
    bar,
    wrap,
    onKeyDown,
    start,
    pdf: pdf ? { open: finding, fieldRef, onClose: close } : null,
  };
}

/** The text Find searches: the code or the rendered report, never the sentence over it. */
const searched = (body: HTMLElement | null): Element | null =>
  body?.querySelector(".code-view, .reader-preview") ?? null;

function ReaderFindBar({
  bodyRef,
  fieldRef,
  partial,
  layout,
  onClose,
}: {
  bodyRef: RefObject<HTMLDivElement | null>;
  fieldRef: RefObject<HTMLInputElement | null>;
  partial: boolean;
  /** Changes when the text is drawn another way: the current match is brought into view again. */
  layout: string;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found>({ ranges: [], more: false });
  const [current, setCurrent] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);
  const queryRef = useRef(query);

  useEffect(() => fieldRef.current?.focus(), [fieldRef]);

  const search = useCallback(
    (words: string) => {
      const root = searched(bodyRef.current);
      const next = root ? findMatches(root, words) : { ranges: [], more: false };
      setFound(next);
      setCurrent((index) => Math.min(index, Math.max(0, next.ranges.length - 1)));
    },
    [bodyRef],
  );

  // The text is drawn again (its colours arrive, Preview and Source change): find again in it.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const observer = new MutationObserver((records) => {
      // The outline's own control and list opening and closing change none of the text.
      const outline = (record: MutationRecord) =>
        (record.target instanceof Element ? record.target : record.target.parentElement)?.closest(
          ".reader-outline",
        ) != null;
      if (!records.every(outline)) search(queryRef.current);
    });
    observer.observe(body, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [bodyRef, search]);

  // Mark every match, the current one more strongly, and bring the current one into view.
  useLayoutEffect(() => {
    const registry = highlights();
    const match = found.ranges[current];
    if (registry && HighlightClass) {
      registry.set(MARKS, new HighlightClass(...found.ranges));
      if (match) registry.set(CURRENT_MARK, new HighlightClass(match));
      else registry.delete(CURRENT_MARK);
    }
    if (match) bringIntoView(match, barRef.current?.offsetHeight ?? 0);
  }, [found, current, layout]);

  useEffect(
    () => () => {
      highlights()?.delete(MARKS);
      highlights()?.delete(CURRENT_MARK);
    },
    [],
  );

  const total = found.ranges.length;
  const step = (by: number) => {
    if (total > 0) setCurrent((index) => (index + by + total) % total);
  };

  return (
    <FindBar
      barRef={barRef}
      fieldRef={fieldRef}
      query={query}
      count={findCount(query, found, current)}
      total={total}
      note={partial ? PART_SHOWN : null}
      onQuery={(words) => {
        queryRef.current = words;
        setQuery(words);
        setCurrent(0);
        search(words);
      }}
      onStep={step}
      onClose={onClose}
    />
  );
}

/**
 * The Find bar itself, the same for every file (F-629): the field, the count, Previous, Next and
 * Close; Enter for the next match, Shift+Enter for the one before, Escape to close. `note` is one
 * sentence under it, when what is searched isn't all of the file.
 */
export function FindBar({
  barRef,
  fieldRef,
  query,
  count,
  total,
  note,
  onQuery,
  onStep,
  onClose,
}: {
  barRef?: RefObject<HTMLDivElement | null>;
  fieldRef: RefObject<HTMLInputElement | null>;
  query: string;
  count: string;
  total: number;
  note: string | null;
  onQuery: (query: string) => void;
  onStep: (by: number) => void;
  onClose: () => void;
}) {
  return (
    <div
      ref={barRef}
      className="reader-find"
      role="search"
      data-testid="reader-find"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="find-bar">
        <SearchIcon />
        <input
          ref={fieldRef}
          type="text"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            onStep(event.shiftKey ? -1 : 1);
          }}
          placeholder="Find in this file"
          aria-label="Find in this file"
          aria-describedby={note ? "reader-find-part" : undefined}
          autoComplete="off"
          spellCheck={false}
        />
        <span className="find-count" role="status" aria-live="polite">
          {count}
        </span>
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Previous match"
          title="Previous match (Shift+Enter)"
          disabled={total === 0}
          onClick={() => onStep(-1)}
        >
          <ArrowUpIcon />
        </button>
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Next match"
          title="Next match (Enter)"
          disabled={total === 0}
          onClick={() => onStep(1)}
        >
          <ArrowDownIcon />
        </button>
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Close find"
          title="Close (Esc)"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      {note && (
        <p className="reader-find-part" id="reader-find-part">
          {note}
        </p>
      )}
    </div>
  );
}
