// Turns a bot reply's parsed Markdown into contiguous native-selectable text segments, aligned
// character-for-character with the engine's `replyWords` offsets so any in-place selection maps
// back to the exact passage (even when a phrase appears more than once).

import { MAX_QUOTE_CHARS, readsRightToLeft } from "@clawtrate/core";
import {
  besideShown,
  blockReadsRightToLeft,
  carriesCredential,
  inlineText,
  itemMarker,
  LINK_JOINER,
  parseMarkdown,
  shownBeside,
  spokenText,
  type Block,
  type Inline,
} from "./markdown.ts";
import { replyWords, type Passage } from "./reply-quotes.ts";
import { S } from "./theme/index.ts";

export type RunStyle = "body" | "strong" | "italic" | "boldItalic" | "mono" | "heading";

export type SelectableRun = {
  text: string;
  style: RunStyle;
  color: "text" | "text-muted" | "accent";
  fill: "none" | "code" | "mark";
  strikethrough: boolean;
  underline: boolean;
  /** Index into `links`, or -1 when not a link. */
  linkIndex: number;
  /** Spacing below this paragraph in unscaled points. */
  paragraphSpacing: number;
  headIndent: number;
  firstLineHeadIndent: number;
  blockquote: boolean;
  /** In a block read from right to left (`blockReadsRightToLeft`). */
  rightToLeft?: true;
};

export type SelectableLink = { kind: "url"; url: string } | { kind: "file"; url: string };

export type SelectableSegment =
  | {
      kind: "selectable";
      runs: SelectableRun[];
      links: SelectableLink[];
      /** For each UTF-16 code unit in `plain`, its index in `words`, or -1 for decoration. */
      wordOffsets: number[];
      plain: string;
      /** VoiceOver label when any link adds host details, else null. */
      spoken: string | null;
      /** Top-level parsed blocks absorbed into this segment (used for non-native fallback). */
      blocks: Block[];
    }
  | {
      kind: "code";
      text: string;
      wordOffsets: number[];
    }
  | {
      kind: "block";
      block: Block;
    };

export type SelectableDoc = {
  words: string;
  segments: SelectableSegment[];
};

function hasThread(nodes: Inline[]): boolean {
  return nodes.some(
    (node) => node.t === "thread" || ("children" in node && hasThread(node.children)),
  );
}

/** Whether a block can be flattened into a single native selectable text view. */
function isInlineSelectableBlock(block: Block, hasThreadLinks: boolean): boolean {
  switch (block.t) {
    case "p":
    case "h":
      return !(hasThreadLinks && hasThread(block.children));
    case "list":
      return block.items.every((item) =>
        item.every((child) => isInlineSelectableBlock(child, hasThreadLinks)),
      );
    case "quote":
      return block.children.every((child) => isInlineSelectableBlock(child, hasThreadLinks));
    case "code":
    case "rule":
    case "table":
      return false;
  }
}

/**
 * Advances a cursor over `words` matching `text`, returning the word index for each UTF-16 code
 * unit of `text` (or -1 where `text` has collapsed/extra whitespace or non-counted decoration).
 */
function alignToWords(
  text: string,
  words: string,
  cursor: { at: number },
  decorative = false,
): number[] {
  if (decorative || text.length === 0) return Array<number>(text.length).fill(-1);
  const offsets = Array<number>(text.length).fill(-1);
  for (const run of text.matchAll(/[ \t\r\n]+|[^ \t\r\n]+/g)) {
    const start = run.index;
    const piece = run[0];
    if (/^[ \t\r\n]/.test(piece)) {
      if (words[cursor.at] === " " || words[cursor.at] === "\n") {
        offsets[start] = cursor.at;
        cursor.at += 1;
      }
      continue;
    }
    // Skip a separator inserted between blocks or words before matching this token.
    while (cursor.at < words.length && (words[cursor.at] === "\n" || words[cursor.at] === " ")) {
      cursor.at += 1;
    }
    for (let i = 0; i < piece.length; i += 1) {
      const ch = piece[i]!;
      if (ch === LINK_JOINER) continue;
      if (words[cursor.at] === ch) {
        offsets[start + i] = cursor.at;
        cursor.at += 1;
      } else {
        // Look ahead briefly in case a block separator or dropped control char intervened.
        const look = words.indexOf(ch, cursor.at);
        if (look >= 0 && look - cursor.at <= 16) {
          offsets[start + i] = look;
          cursor.at = look + 1;
        }
      }
    }
  }
  return offsets;
}

/** Advances the word cursor past a non-selectable block (table, thread-link paragraph, etc.). */
function skipInlines(nodes: Inline[], words: string, cursor: { at: number }) {
  for (const node of nodes) {
    switch (node.t) {
      case "text":
      case "code":
        alignToWords(node.text, words, cursor);
        break;
      case "thread":
        alignToWords(node.title, words, cursor);
        break;
      case "break":
        if (words[cursor.at] === "\n") cursor.at += 1;
        break;
      case "strong":
      case "em":
      case "del":
      case "link":
      case "file":
        skipInlines(node.children, words, cursor);
        break;
    }
  }
}

function skipBlock(block: Block, words: string, cursor: { at: number }) {
  if (block.uncounted) return;
  switch (block.t) {
    case "p":
    case "h":
      skipInlines(block.children, words, cursor);
      break;
    case "list":
      for (const item of block.items) for (const child of item) skipBlock(child, words, cursor);
      break;
    case "quote":
      for (const child of block.children) skipBlock(child, words, cursor);
      break;
    case "code":
      alignToWords(block.text, words, cursor);
      break;
    case "table":
      for (const row of [block.header, ...block.rows]) {
        for (const cell of row) skipInlines(cell, words, cursor);
      }
      break;
    case "rule":
      break;
  }
}

type Format = {
  strong: boolean;
  em: boolean;
  del: boolean;
  heading: boolean;
  linkIndex: number;
  color: "text" | "text-muted" | "accent";
  underline: boolean;
};

type ParagraphStyle = {
  headIndent: number;
  firstLineHeadIndent: number;
  blockquote: boolean;
  spacing: number;
};

/** Room for a list's marker, in points at the default text size. */
const markerWidth = (marker: string) => (marker === "• " ? 13 : 20);

function styleOf(fmt: Format): RunStyle {
  if (fmt.heading) return "heading";
  if (fmt.strong && fmt.em) return "boldItalic";
  if (fmt.strong) return "strong";
  if (fmt.em) return "italic";
  return "body";
}

/**
 * Builds native-selectable segments from a bot reply's Markdown, preserving exact word alignment
 * with `replyWords(markdown)` across multi-paragraph replies, lists, blockquotes, links and code.
 */
export function buildSelectableDoc(
  markdown: string,
  mark: { start: number; end: number } | null,
  options: {
    redact: (text: string) => string;
    hasThreadLinks: boolean;
    hasFileLink: (url: string) => boolean;
  },
): SelectableDoc {
  const { words } = replyWords(markdown);
  const blocks = parseMarkdown(markdown, mark);
  const segments: SelectableSegment[] = [];
  const cursor = { at: 0 };

  let currentRuns: SelectableRun[] = [];
  let currentLinks: SelectableLink[] = [];
  let currentOffsets: number[] = [];
  let currentPlain = "";
  let currentBlocks: Block[] = [];
  let spokenParts: string[] = [];
  let hasSpokenAdditions = false;
  let lastParagraphIndex = -1;
  let direction: Pick<SelectableRun, "rightToLeft"> = {};
  let uncounted = false;

  const flushSelectable = () => {
    if (currentRuns.length === 0) {
      currentBlocks = [];
      return;
    }
    // Remove spacing after the final paragraph in this segment so the container's gap handles it.
    if (lastParagraphIndex >= 0) {
      for (let i = lastParagraphIndex; i < currentRuns.length; i += 1) {
        currentRuns[i] = { ...currentRuns[i]!, paragraphSpacing: 0 };
      }
    }
    segments.push({
      kind: "selectable",
      runs: currentRuns,
      links: currentLinks,
      wordOffsets: currentOffsets,
      plain: currentPlain,
      spoken: hasSpokenAdditions ? spokenParts.join("\n") : null,
      blocks: currentBlocks,
    });
    currentRuns = [];
    currentLinks = [];
    currentOffsets = [];
    currentPlain = "";
    currentBlocks = [];
    spokenParts = [];
    hasSpokenAdditions = false;
    lastParagraphIndex = -1;
  };

  const pushRun = (
    text: string,
    fmt: Partial<SelectableRun> & Pick<SelectableRun, "style" | "color">,
    para: ParagraphStyle,
    decorative = false,
  ) => {
    if (text.length === 0) return;
    const offsets = alignToWords(text, words, cursor, decorative || uncounted);
    currentRuns.push({
      text,
      style: fmt.style,
      color: fmt.color,
      fill: fmt.fill ?? "none",
      strikethrough: fmt.strikethrough ?? false,
      underline: fmt.underline ?? false,
      linkIndex: fmt.linkIndex ?? -1,
      paragraphSpacing: para.spacing,
      headIndent: para.headIndent,
      firstLineHeadIndent: para.firstLineHeadIndent,
      blockquote: para.blockquote,
      ...direction,
    });
    currentOffsets.push(...offsets);
    currentPlain += text;
  };

  const startParagraph = (para: ParagraphStyle) => {
    if (currentRuns.length > 0) {
      // Newline terminates the previous paragraph, inheriting its paragraph spacing.
      const prev = currentRuns[currentRuns.length - 1]!;
      currentRuns.push({
        text: "\n",
        style: "body",
        color: "text",
        fill: "none",
        strikethrough: false,
        underline: false,
        linkIndex: -1,
        paragraphSpacing: prev.paragraphSpacing,
        headIndent: prev.headIndent,
        firstLineHeadIndent: prev.firstLineHeadIndent,
        blockquote: prev.blockquote,
        ...(prev.rightToLeft && { rightToLeft: true }),
      });
      currentOffsets.push(-1);
      currentPlain += "\n";
    }
    lastParagraphIndex = currentRuns.length;
    void para;
  };

  const emitInlines = (nodes: Inline[], fmt: Format, para: ParagraphStyle) => {
    for (const node of nodes) {
      switch (node.t) {
        case "text":
          if (node.text === LINK_JOINER) break;
          pushRun(
            node.text,
            {
              style: styleOf(fmt),
              color: fmt.color,
              fill: node.mark ? "mark" : "none",
              strikethrough: fmt.del,
              underline: fmt.underline,
              linkIndex: fmt.linkIndex,
            },
            para,
          );
          break;
        case "break":
          pushRun("\n", { style: "body", color: fmt.color }, para, true);
          if (!uncounted && words[cursor.at] === "\n") cursor.at += 1;
          break;
        case "thread":
          pushRun(
            options.redact(node.title),
            { style: styleOf(fmt), color: fmt.color, strikethrough: fmt.del },
            para,
          );
          break;
        case "beside":
          pushRun(
            shownBeside(node.text, options.redact),
            {
              style: styleOf(fmt),
              color: fmt.color,
              strikethrough: fmt.del,
              underline: fmt.underline,
              linkIndex: fmt.linkIndex,
            },
            para,
            true,
          );
          break;
        case "strong":
          emitInlines(node.children, { ...fmt, strong: true }, para);
          break;
        case "em":
          emitInlines(node.children, { ...fmt, em: true }, para);
          break;
        case "del":
          emitInlines(node.children, { ...fmt, del: true }, para);
          break;
        case "code":
          pushRun(
            node.text,
            {
              style: "mono",
              color: fmt.color,
              fill: node.mark ? "mark" : "code",
              strikethrough: fmt.del,
              underline: fmt.underline,
              linkIndex: fmt.linkIndex,
            },
            para,
          );
          break;
        case "file": {
          if (options.hasFileLink(node.url)) {
            const linkIndex = currentLinks.push({ kind: "file", url: node.url }) - 1;
            emitInlines(
              node.children,
              { ...fmt, color: "accent", underline: true, linkIndex },
              para,
            );
          } else {
            emitInlines(node.children, fmt, para);
          }
          break;
        }
        case "link": {
          if (carriesCredential(node.url, options.redact)) {
            emitInlines(node.children, fmt, para);
            break;
          }
          const linkIndex = currentLinks.push({ kind: "url", url: node.url }) - 1;
          emitInlines(node.children, { ...fmt, color: "accent", underline: true, linkIndex }, para);
          const beside = besideShown(node);
          if (beside !== null) {
            pushRun(beside, { style: "body", color: "text-muted", linkIndex }, para, true);
          }
          break;
        }
      }
    }
  };

  const emitBlock = (
    block: Block,
    indent: number,
    blockquote: boolean,
    prefix: string | null,
    spacing: number,
  ) => {
    const outer = uncounted;
    const around = direction;
    uncounted ||= block.uncounted === true;
    switch (block.t) {
      case "p":
      case "h": {
        const para: ParagraphStyle = {
          headIndent: indent + (prefix ? markerWidth(prefix) : 0),
          firstLineHeadIndent: indent,
          blockquote,
          spacing,
        };
        startParagraph(para);
        if (prefix) {
          pushRun(prefix, { style: "body", color: "text-muted" }, para, true);
        }
        const spoken = spokenText(block.children, options.redact);
        if (spoken !== null) {
          hasSpokenAdditions = true;
          spokenParts.push(prefix ? `${prefix}${spoken}` : spoken);
        } else {
          const fallback = inlineText(block.children, options.redact);
          spokenParts.push(prefix ? `${prefix}${fallback}` : fallback);
        }
        emitInlines(
          block.children,
          {
            strong: false,
            em: false,
            del: false,
            heading: block.t === "h",
            linkIndex: -1,
            color: "text",
            underline: false,
          },
          para,
        );
        // To iOS each line is a paragraph: one after a break stands under the first one's words,
        // and only the last has the space below.
        const lines = currentRuns
          .splice(lastParagraphIndex)
          .flatMap((run) => run.text.split(/(?<=\n)/).map((text) => ({ ...run, text })));
        const lastBreak = lines.findLastIndex((run) => run.text.endsWith("\n"));
        // Each line of a sentence and its translation is read its own way; an item's, its list's.
        let lineStart = 0;
        if (!prefix && lastBreak >= 0)
          lines.forEach((run, at) => {
            if (!run.text.endsWith("\n") && at < lines.length - 1) return;
            const line = lines.slice(lineStart, at + 1);
            lineStart = at + 1;
            const said = line.map((part) => (part.style === "mono" ? "" : part.text)).join("");
            if (!/\p{L}/u.test(said)) return;
            for (const part of line) {
              delete part.rightToLeft;
              if (readsRightToLeft(said)) part.rightToLeft = true;
            }
          });
        let firstLineHeadIndent = indent;
        lines.forEach((run, at) => {
          const paragraphSpacing = at <= lastBreak ? 0 : spacing;
          currentRuns.push({ ...run, paragraphSpacing, firstLineHeadIndent });
          if (run.text.endsWith("\n")) firstLineHeadIndent = para.headIndent;
        });
        break;
      }
      case "list":
        block.items.forEach((item, index) => {
          const marker = itemMarker(block, index);
          item.forEach((child, childIndex) => {
            const isLast = index === block.items.length - 1 && childIndex === item.length - 1;
            emitBlock(
              child,
              // What follows an item's first line, a list inside it included, stands under its words.
              childIndex === 0 ? indent : indent + markerWidth(marker),
              blockquote,
              childIndex === 0 ? marker : null,
              isLast ? spacing : S["space-1"],
            );
          });
        });
        break;
      case "quote":
        block.children.forEach((child, index) => {
          direction = blockReadsRightToLeft(child) ? { rightToLeft: true } : {};
          emitBlock(
            child,
            indent + S["space-3"] + 2,
            true,
            index === 0 ? prefix : null,
            index === block.children.length - 1 ? spacing : S["space-2"],
          );
        });
        break;
      default:
        break;
    }
    uncounted = outer;
    direction = around;
  };

  for (const block of blocks) {
    if (isInlineSelectableBlock(block, options.hasThreadLinks)) {
      currentBlocks.push(block);
      direction = blockReadsRightToLeft(block) ? { rightToLeft: true } : {};
      emitBlock(block, 0, false, null, S["space-2"]);
    } else if (block.t === "code") {
      flushSelectable();
      const offsets = alignToWords(block.text, words, cursor, block.uncounted);
      segments.push({ kind: "code", text: block.text, wordOffsets: offsets });
    } else {
      flushSelectable();
      skipBlock(block, words, cursor);
      segments.push({ kind: "block", block });
    }
  }
  flushSelectable();
  return { words, segments };
}

/**
 * Maps a UTF-16 selection range from a selectable segment onto the engine's counted words
 * (`Passage`), returning null when the selection covers only whitespace or decoration.
 */
export function passageFromSelection(
  words: string,
  wordOffsets: readonly number[],
  selection: { start: number; end: number },
): Passage | null {
  if (selection.end <= selection.start) return null;
  let first = -1;
  let last = -1;
  const end = Math.min(selection.end, wordOffsets.length);
  for (let i = Math.max(0, selection.start); i < end; i += 1) {
    const at = wordOffsets[i]!;
    if (at < 0) continue;
    if (first < 0) first = at;
    last = at + 1;
  }
  while (first >= 0 && first < last && /\s/.test(words[first]!)) first += 1;
  while (last > first && /\s/.test(words[last - 1]!)) last -= 1;
  if (first < 0 || first >= last) return null;
  const text = words.slice(first, last);
  const kept = text.slice(0, MAX_QUOTE_CHARS).replace(/[\ud800-\udbff]$/, "");
  return { at: first, text: kept, cut: kept.length < text.length };
}
