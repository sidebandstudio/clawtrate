// Find and Wrap lines in the reader (F-629, F-630), for a file a bot handed over and a workspace
// file opened from Files alike. Find reads the
// text the reader has already drawn and marks matches with ranges over it, drawn as highlights:
// nothing of the file is turned into markup, and no node of the page is added, moved or changed,
// so what Copy and a selection give, and the code's colouring, stay as they are.

import { MAX_FIND_MATCHES } from "@clawtrate/core";
import { useCallback, useSyncExternalStore } from "react";
import { readPreference, writePreference } from "../preferences.ts";
import { languageOf } from "./artifact.ts";
import { hasViews, type ArtifactPhase } from "./ArtifactReader.tsx";

type Content = Extract<ArtifactPhase, { status: "content" }>;

/** What Find and Wrap lines act on in what the reader draws: null when neither does. */
export type FindScope = {
  /** The reader draws only the first part of the text. */
  partial: boolean;
  /** The kind of lines drawn, which Wrap lines folds; null when no lines are (a rendered report). */
  lines: "code" | "text" | null;
  /** A rendered Markdown preview is drawn: Outline reads its headings (F-632). */
  outline: boolean;
};

/**
 * Whether the reader offers Find for `content` in `view`, and Wrap lines: text, code and rendered
 * Markdown, and the Source of every other text. Never a PDF, a picture, a page's preview or a
 * table's.
 */
export function findScope(
  content: Content | null,
  view: "preview" | "source",
  name: string,
): FindScope | null {
  if (!content) return null;
  // A Word document's text is what the reader drew of it (F-650), with its headings' Outline.
  if (content.body === "docx")
    return content.docx ? { partial: content.docx.cut, lines: null, outline: true } : null;
  // A presentation's text is what the reader drew of its slides (F-652); slides have no headings.
  if (content.body === "pptx")
    return content.pptx
      ? {
          partial: content.pptx.cut || content.pptx.totalSlides > content.pptx.slides.length,
          lines: null,
          outline: false,
        }
      : null;
  if (content.text === null) return null;
  // A body without Preview and Source beside it shows its text as it came.
  const viewed = hasViews(content) ? view : "source";
  const laidOut = content.body === "json" && viewed === "preview" && content.layout !== null;
  const partial = (laidOut ? content.layout?.cut : content.preview?.cut) != null;
  switch (content.body) {
    case "code":
      return { partial, lines: linesOf(name, content.mimeType), outline: false };
    case "markdown":
      return viewed === "source"
        ? { partial, lines: "code", outline: false }
        : { partial, lines: null, outline: true };
    case "json":
      return { partial, lines: "code", outline: false };
    case "table":
      return viewed === "source" ? { partial, lines: "text", outline: false } : null;
    case "html":
    case "svg":
      return viewed === "source" ? { partial, lines: "code", outline: false } : null;
    default:
      return null;
  }
}

/** Code when its language is known, plain text otherwise: each keeps its own Wrap lines. */
const linesOf = (name: string, mimeType: string | null): "code" | "text" =>
  languageOf(name, mimeType) === null ? "text" : "code";

/**
 * The same for a workspace file opened from Files (`Reader.tsx`), read whole: its text in Source,
 * and a Markdown file's rendered Preview. Never its Changes (a comparison, whose signs and hidden
 * words are not the file's text), a picture or a recording.
 */
export function workspaceScope(
  file: { kind: string; text: string | null; mimeType: string } | null,
  view: string | null,
  name: string,
): FindScope | null {
  if (file?.kind !== "text" || file.text === null) return null;
  if (view === "preview") return { partial: false, lines: null, outline: true };
  if (view === "source")
    return {
      partial: false,
      lines: isMarkdown(name) ? "code" : linesOf(name, file.mimeType),
      outline: false,
    };
  return null;
}

const isMarkdown = (name: string) => /\.(md|markdown|mdx)$/i.test(name);

/** ⌘F on a Mac, Ctrl+F elsewhere, with no other modifier. */
export function isFindKey(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
  mac: boolean,
): boolean {
  return (
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === "f"
  );
}

/**
 * `text` with letter case ignored, each character folded only when that keeps its length, so an
 * offset in the folded text is the same offset in the text. Σ lowers to ς at a word's end and to
 * σ elsewhere, so ς folds to σ, as Unicode's case folding has it: `Σ` finds the end of `ΟΣ`.
 */
export function foldCase(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower.replaceAll("ς", "σ");
  let out = "";
  for (const char of text) {
    const folded = char.toLowerCase();
    out += folded.length === char.length ? folded : char;
  }
  return out.replaceAll("ς", "σ");
}

/** What the person reads but never searches: line numbers, buttons and words for screen readers. */
const SKIPPED = '.ln, button, [aria-hidden="true"], .visually-hidden';

/** The nearest element around `node`, under `root`, that is laid out as a block. */
function blockOf(node: Node, root: Element, cache: Map<Element, boolean>): Element {
  // A code line's text is its block, whatever it is coloured with.
  const line = node.parentElement?.closest(".lc");
  if (line && root.contains(line)) return line;
  for (let element = node.parentElement; element && element !== root;) {
    let inline = cache.get(element);
    if (inline === undefined) {
      inline = getComputedStyle(element).display.startsWith("inline");
      cache.set(element, inline);
    }
    if (!inline) return element;
    element = element.parentElement;
  }
  return root;
}

/**
 * The matches found, at most `MAX_FIND_MATCHES`, in the order they are drawn, and whether there are
 * more past them. `split` gives, for a match that runs from a Word paragraph's part before a new
 * page into its part after it with a header or footer drawn between them, the two parts' ranges:
 * those are marked, so the header and footer between never are.
 */
export type Found = { ranges: Range[]; more: boolean; split?: Map<Range, Range[]> };

/** The ranges a match marks: its parts, where it has them, else itself. */
export const marksOf = (found: Found, match: Range): Range[] => found.split?.get(match) ?? [match];

/** A Word sheet's header or footer: its text is searched on its own, apart from the body's. */
const FRAME = ".docx-header, .docx-footer";

/**
 * Every occurrence of `needle` in the text drawn under `root`, letter case ignored: the first
 * `limit` in the order drawn.
 * The needle is plain text: nothing in it is a pattern. A match never runs from one block into the
 * next (one line of code into the next, a paragraph into a list), except from a Word paragraph's
 * part before a new page into its part after it, past any header or footer drawn between them, and
 * never takes in a line number, a button or text drawn only for a screen reader. A Word sheet's
 * header and footer are searched on their own: no match joins their text to the body's.
 */
export function findMatches(root: Element, needle: string, limit = MAX_FIND_MATCHES): Found {
  const query = foldCase(needle);
  const ranges: Range[] = [];
  if (!query) return { ranges, more: false };
  let more = false;
  const split = new Map<Range, Range[]>();
  const cache = new Map<Element, boolean>();
  /**
   * Text to search, its nodes, where a part after a new page joins it past a frame, and the
   * headers and footers drawn there, each searched where it falls.
   */
  type Run = {
    text: string;
    nodes: { node: Text; start: number }[];
    gaps: number[];
    frames: { at: number; side: Run }[];
  };
  const empty = (): Run => ({ text: "", nodes: [], gaps: [], frames: [] });
  let run = empty();
  let runBlock: Element | null = null;
  // A header's or footer's text, searched apart.
  let side = empty();
  let sideBlock: Element | null = null;
  // Whether a header's or footer's text came since the body's last text.
  let framed = false;
  const at = (of: Run, offset: number, end: boolean): [Text, number] => {
    // The node holding the offset; an end offset belongs to the node it closes.
    let index = of.nodes.length - 1;
    while (index > 0 && (end ? of.nodes[index]!.start >= offset : of.nodes[index]!.start > offset))
      index -= 1;
    const { node, start } = of.nodes[index]!;
    return [node, offset - start];
  };
  const rangeOf = (of: Run, from: number, to: number) => {
    const range = document.createRange();
    range.setStart(...at(of, from, false));
    range.setEnd(...at(of, to, true));
    return range;
  };
  const search = (of: Run) => {
    const text = foldCase(of.text);
    for (
      let from = text.indexOf(query);
      from !== -1;
      from = text.indexOf(query, from + query.length)
    ) {
      // Matches are kept in the order drawn, so the limit keeps the first: a frame drawn inside
      // the paragraph before this match is searched before it.
      while (of.frames[0] && of.frames[0].at <= from) search(of.frames.shift()!.side);
      if (ranges.length === limit) {
        more = true;
        break;
      }
      const to = from + query.length;
      const range = rangeOf(of, from, to);
      ranges.push(range);
      // Across a header or footer: marked as its parts, the text between left unmarked.
      const cuts = of.gaps.filter((gap) => gap > from && gap < to);
      if (cuts.length)
        split.set(
          range,
          [from, ...cuts].map((start, index) => rangeOf(of, start, cuts[index] ?? to)),
        );
    }
    for (const frame of of.frames) search(frame.side);
  };
  const searchBody = () => {
    search(run);
    run = empty();
  };
  const searchSide = () => {
    // A paragraph a page splits may go on past the frame: the frame waits in it. Any other body
    // drawn before the frame ends there, so it is searched first.
    if (run.nodes.length && runBlock?.hasAttribute("data-continues"))
      run.frames.push({ at: run.text.length, side });
    else {
      searchBody();
      search(side);
    }
    side = empty();
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) =>
      node instanceof Element && node.matches(SKIPPED)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node && !more; node = walker.nextNode()) {
    if (!(node instanceof Text) && !(node instanceof HTMLBRElement)) continue;
    const inFrame = (node instanceof Element ? node : node.parentElement)?.closest(FRAME) != null;
    if (node instanceof HTMLBRElement) {
      if (inFrame) searchSide();
      else searchBody();
      continue;
    }
    const block = blockOf(node, root, cache);
    if (inFrame) {
      if (block !== sideBlock) searchSide();
      sideBlock = block;
      side.nodes.push({ node, start: side.text.length });
      side.text += node.data;
      framed = true;
      continue;
    }
    if (side.nodes.length) searchSide();
    sideBlock = null;
    if (block !== runBlock) {
      // A Word paragraph a page splits is one paragraph: its part after the new page goes on.
      const goesOn =
        block.hasAttribute("data-continued") && runBlock?.hasAttribute("data-continues");
      if (!goesOn) searchBody();
      else if (framed) run.gaps.push(run.text.length);
      runBlock = block;
    }
    framed = false;
    run.nodes.push({ node, start: run.text.length });
    run.text += node.data;
  }
  if (!more) {
    searchSide();
    searchBody();
  }
  return split.size ? { ranges, more, split } : { ranges, more };
}

/** "3 of 12", "No matches", or past the bound "3 of the first 1,000"; nothing before a word. */
export function findCount(query: string, found: Found, current: number): string {
  if (!query) return "";
  if (found.ranges.length === 0) return "No matches";
  const count = (value: number) => value.toLocaleString("en-US");
  const total = count(found.ranges.length);
  return `${count(current + 1)} of ${found.more ? `the first ${total}` : total}`;
}

/** Said under the field when the reader draws only part of the file. */
export const PART_SHOWN = "In the part shown";

/** Room kept beside a match brought into view sideways. */
const SIDE_ROOM = 24;

/**
 * Scroll each box around `range` that scrolls, inner first, until the range is in view: sideways
 * in a code line that runs past the pane, back to the lines' start whenever the match fits there
 * (their numbers in view) and otherwise only as far as it needs; then up or down, leaving `top`
 * clear for the Find bar. It jumps, with nothing animated.
 */
export function bringIntoView(range: Range, top = 0): void {
  const text = range.startContainer.parentElement;
  // A match inside a closed disclosure (a diagram's Source, a slide's Notes) is opened first: a
  // match Find counts is one it can show.
  for (let box = text; box; box = box.parentElement)
    if (box.tagName === "DETAILS" && !(box as HTMLDetailsElement).open)
      (box as HTMLDetailsElement).open = true;
  // A wrapped chunk can be much taller than its estimate. Lay out just the match's chunk
  // before scrolling, or the pane can stop at the estimated end of the comparison.
  const chunk = text?.closest<HTMLElement>(".compare-lines[data-wrap] .compare-chunk");
  const skipped = chunk && !text?.checkVisibility({ contentVisibilityAuto: true }) ? chunk : null;
  if (skipped) skipped.style.contentVisibility = "visible";
  for (let box = text; box; box = box.parentElement) {
    const style = getComputedStyle(box);
    const at = range.getBoundingClientRect();
    const edge = box.getBoundingClientRect();
    if (/auto|scroll/.test(style.overflowX) && box.scrollWidth > box.clientWidth) {
      // Where the match ends from the start of the box's content.
      const end = at.right - edge.left + box.scrollLeft;
      if (end <= box.clientWidth - SIDE_ROOM) box.scrollLeft = 0;
      else {
        const sign = box.classList.contains("compare-lines")
          ? text?.closest(".diff-line")?.querySelector(".sign")
          : null;
        const left = sign?.getBoundingClientRect().right ?? edge.left;
        if (at.left < left || at.right > edge.right - SIDE_ROOM) {
          const target = end - box.clientWidth + SIDE_ROOM;
          // For a long match, give up the extra room before hiding its start under the sign.
          const start = Math.floor(box.scrollLeft + at.left - left);
          box.scrollLeft = sign ? Math.min(target, start) : target;
        }
      }
    }
    if (/auto|scroll/.test(style.overflowY) && box.scrollHeight > box.clientHeight) {
      if (at.top < edge.top + top || at.bottom > edge.bottom)
        box.scrollTop += at.top - edge.top - top - (box.clientHeight - top) / 3;
    }
  }
  if (skipped) skipped.style.contentVisibility = "";
}

// Wrap lines: one choice for code, one for plain text and one for a comparison of two files
// (F-638), kept on this device with the app's other choices (`preferences.ts`), and in memory when
// the device keeps nothing. Code and text start off, as the reader drew both before there was a
// choice; a comparison starts on, so no changed line is ever cut at the edge.
export type WrapKind = "code" | "text" | "compare";
const wrapKey = (lines: WrapKind) => `wrapLines.${lines}`;
/** Whether lines of a kind wrap before the person has chosen. */
export const wrapsFirst = (lines: WrapKind): boolean => lines === "compare";
const wrapMemory = new Map<string, boolean>();
const wrapListeners = new Set<() => void>();
/** Whether lines of a kind wrap, from what this device keeps for them ("on", "off" or nothing). */
export const wrapFromStored = (lines: WrapKind, stored: string | null): boolean =>
  stored === "on" ? true : stored === "off" ? false : wrapsFirst(lines);
/** What this device keeps for a choice: only what differs from the first one. */
export const wrapToStore = (lines: WrapKind, wrapped: boolean): string | null =>
  wrapped === wrapsFirst(lines) ? null : wrapped ? "on" : "off";
const wrapsNow = (lines: WrapKind) =>
  wrapMemory.get(lines) ?? wrapFromStored(lines, readPreference(wrapKey(lines)));

/** Whether `lines` wrap, and the setter that keeps the choice on this device. */
export function useWrapLines(lines: WrapKind | null): [boolean, (wrapped: boolean) => void] {
  const wrapped = useSyncExternalStore(
    (listener) => {
      wrapListeners.add(listener);
      return () => wrapListeners.delete(listener);
    },
    () => lines !== null && wrapsNow(lines),
  );
  const choose = useCallback(
    (next: boolean) => {
      if (lines === null) return;
      wrapMemory.set(lines, next);
      // Only what differs from the first choice is written: "on" for code and text, "off" here.
      writePreference(wrapKey(lines), wrapToStore(lines, next));
      for (const listener of wrapListeners) listener();
    },
    [lines],
  );
  return [wrapped, choose];
}
