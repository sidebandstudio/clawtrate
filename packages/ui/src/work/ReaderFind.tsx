// Find, Wrap lines and Outline in the reader (F-629, F-630, F-632), the same in both readers: a
// file a bot handed over (`ArtifactReader.tsx`) and a workspace file opened from Files
// (`Reader.tsx`). The buttons in the reader's head, ⌘F (Ctrl+F) while focus is in the reader, the
// Find bar over the text, and Wrap lines for code and plain text. Each reader says what its view
// draws (`findScope`, `workspaceScope`); what finds and marks is in `reader-find.ts`, and Outline
// in `MarkdownOutline.tsx`.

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
import { composing } from "../held-keys.ts";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, CloseIcon, SearchIcon } from "../icons.tsx";
import { focusNextFrame } from "../chat-focus.ts";
import { menuHasKeyboard } from "../window-keys.ts";
import { useOutline } from "./MarkdownOutline.tsx";
import { heldHeight, useHeldHead } from "./reader-head.ts";
import {
  bringIntoView,
  findCount,
  findMatches,
  marksOf,
  isFindKey,
  PART_SHOWN,
  useWrapLines,
  type FindScope,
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

/** Find's name, on its button, its field and its item in the head's "More" menu. */
export const FIND_NAME = "Find in this file";

const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");

/** What the reader shows of Find, Wrap lines and Outline for the file open now. */
export type ReaderTools = {
  /** Outline and Find for the reader's head; null when neither applies to what is drawn. */
  button: ReactNode;
  /** Outline's button alone, for a head that folds its actions; null without an outline. */
  outline: ReactNode;
  /** Find's button alone, for a head that folds its actions; null when nothing can be found. */
  find: ReactNode;
  /** Opens Outline's list, as its button does (the head's "More" menu has it when it folds). */
  startOutline: () => void;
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
  scope: drawnScope,
  pdf = false,
  view,
  drawn,
  bodyRef,
  headingRef,
}: {
  /** What the reader's view draws: `findScope` or `workspaceScope`. */
  scope: FindScope | null;
  /** A PDF is open: its viewer searches every page and draws Find's bar (`pdf-find.ts`). */
  pdf?: boolean;
  /** The view open (Preview, Source, Changes). */
  view: string;
  /** What the body is drawn from: it changes whenever other text is drawn. */
  drawn: unknown;
  bodyRef: RefObject<HTMLDivElement | null>;
  /** The reader's name in its head: the title row it is held in. */
  headingRef: RefObject<HTMLHeadingElement | null>;
}): ReaderTools {
  // A PDF's text is searched by its viewer, over every page (`pdf-find.ts`).
  const scope: FindScope | null = pdf
    ? { partial: false, lines: null, outline: false }
    : drawnScope;
  const outline = useOutline({ bodyRef, on: scope?.outline === true, drawn });
  useHeldHead(headingRef, drawn);
  const [wrap, setWrap] = useWrapLines(scope?.lines ?? null);
  const [open, setOpen] = useState(false);
  // A view with nothing to find (Changes) closes Find: back in Source, it opens only when asked.
  if (open && scope === null) setOpen(false);
  const finding = open && scope !== null;
  const opener = useRef<HTMLElement | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const start = useCallback(() => {
    // An open field takes focus again with its words selected. A new field focuses
    // itself when it mounts. A second focus next frame can undo a move to Source.
    if (finding) {
      fieldRef.current?.focus();
      fieldRef.current?.select();
      return;
    }
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    setOpen(true);
  }, [finding]);

  const close = useCallback(() => {
    setOpen(false);
    const back = opener.current;
    opener.current = null;
    focusNextFrame(() => (back?.isConnected ? back : (buttonRef.current ?? bodyRef.current)));
  }, [bodyRef]);

  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (!scope || composing(event) || !isFindKey(event, isMac())) return false;
    // Find belongs to this reader's outline too. Other menus keep the shortcut.
    if (menuHasKeyboard() && !document.activeElement?.closest(".reader-outline-list")) return false;
    // The reader's own: the conversation's Find, which takes the key elsewhere, never sees it.
    event.preventDefault();
    event.stopPropagation();
    outline.dismiss();
    start();
    return true;
  };

  const shortcut = isMac() ? "⌘F" : "Ctrl+F";
  const find = scope && (
    <button
      ref={buttonRef}
      type="button"
      className="icon-button"
      data-variant="quiet"
      aria-label={FIND_NAME}
      title={`Find (${shortcut})`}
      onClick={start}
    >
      <SearchIcon />
    </button>
  );
  const button = (outline.button || find) && (
    <>
      {outline.button}
      {find}
    </>
  );

  const bar = !pdf && (outline.list || (scope && (scope.lines !== null || finding))) && (
    <>
      {outline.list}
      {scope?.lines != null && (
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
      {finding && scope && (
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
    outline: outline.button,
    find,
    startOutline: outline.start,
    bar,
    wrap,
    onKeyDown,
    start,
    pdf: pdf ? { open: finding, fieldRef, onClose: close } : null,
  };
}

/** The text Find searches: the code, the rendered report or a comparison's lines, never a sentence over them. */
const searched = (body: HTMLElement | null): Element | null =>
  body?.querySelector(".code-view, .reader-preview, .compare-lines") ?? null;

/** The chunk of an unwrapped comparison holding `match`, while the browser hasn't drawn it. */
function undrawnChunk(match: Range): Element | null {
  const text = match.startContainer.parentElement;
  const chunk = text?.closest(".compare-lines:not([data-wrap]) .compare-chunk") ?? null;
  return chunk && !text?.checkVisibility({ contentVisibilityAuto: true }) ? chunk : null;
}

const DRAWN = "contentvisibilityautostatechange";

/**
 * A chunk far from the view isn't laid out (`.compare-chunk` in `files.css`), so a long line in it
 * adds no width yet and bringing a match there into view stops short sideways. Once the chunk is
 * drawn, the same match is brought into view once more: only when it was left past the list's
 * edge, and only if the list hasn't been scrolled sideways since. The stop it returns runs when
 * the match is no longer the current one, Find closes or the text is drawn another way.
 */
function againOnceDrawn(chunk: Element, match: Range, top: number): (() => void) | undefined {
  const list = chunk.closest(".compare-lines")!;
  const at = match.getBoundingClientRect();
  const edge = list.getBoundingClientRect();
  if (at.left >= edge.left && at.right <= edge.right) return;
  const left = list.scrollLeft;
  const drawn = (event: Event) => {
    if ((event as ContentVisibilityAutoStateChangeEvent).skipped) return;
    chunk.removeEventListener(DRAWN, drawn);
    if (list.scrollLeft === left) bringIntoView(match, top);
  };
  chunk.addEventListener(DRAWN, drawn);
  return () => chunk.removeEventListener(DRAWN, drawn);
}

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
  const [keepPlace, setKeepPlace] = useState(false);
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

  // The text is drawn again (its colours arrive, Preview and Source change): find again in it. A
  // new root (a comparison opened or closed) is searched at once: the matches of the old one go.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    let live = true;
    queueMicrotask(() => {
      if (!live || !queryRef.current) return;
      // Back from Compare, mark the file again but keep its place through automatic redraws.
      setKeepPlace(body.matches(".reader-body"));
      search(queryRef.current);
    });
    const observer = new MutationObserver(() => search(queryRef.current));
    observer.observe(body, { childList: true, characterData: true, subtree: true });
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [bodyRef, search]);

  // Switching views or toggling Wrap lines should show the current match again.
  useLayoutEffect(() => setKeepPlace(false), [layout]);

  // Mark every match, the current one more strongly, and bring the current one into view.
  useLayoutEffect(() => {
    const registry = highlights();
    const match = found.ranges[current];
    if (registry && HighlightClass) {
      registry.set(
        MARKS,
        new HighlightClass(...found.ranges.flatMap((each) => marksOf(found, each))),
      );
      if (match) registry.set(CURRENT_MARK, new HighlightClass(...marksOf(found, match)));
      else registry.delete(CURRENT_MARK);
    }
    if (!match || keepPlace) return;
    // Clear of what is held at the top: the title row and this bar.
    const top = heldHeight(barRef.current);
    const chunk = undrawnChunk(match);
    bringIntoView(match, top);
    if (chunk) return againOnceDrawn(chunk, match, top);
  }, [found, current, layout, keepPlace]);

  useEffect(
    () => () => {
      highlights()?.delete(MARKS);
      highlights()?.delete(CURRENT_MARK);
    },
    [],
  );

  const total = found.ranges.length;
  const step = (by: number) => {
    if (total === 0) return;
    setKeepPlace(false);
    setCurrent((index) => (index + by + total) % total);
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
        setKeepPlace(false);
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
        if (composing(event)) return;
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
            if (event.key !== "Enter" || composing(event)) return;
            event.preventDefault();
            onStep(event.shiftKey ? -1 : 1);
          }}
          placeholder={FIND_NAME}
          aria-label={FIND_NAME}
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
