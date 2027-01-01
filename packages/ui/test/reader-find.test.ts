// Find and Wrap lines in the reader of a file a bot handed over (F-629, F-630): which files they
// are offered for, the key, the count's words and its bound, and letter case ignored without moving
// a match. What a browser draws (the marks, copying, wrapping, focus) is held by
// visual/reader-find.visual.spec.ts.

import { MAX_FIND_MATCHES, type ChatFile } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { foldCase } from "../src/work/fold-case.ts";
import { contentPhase } from "../src/work/ArtifactReader.tsx";
import {
  findCount,
  findMatches,
  findScope,
  isFindKey,
  PART_SHOWN,
  workspaceScope,
  type Found,
} from "../src/work/reader-find.ts";

const file = (name: string, mimeType: string | null): ChatFile => ({
  artifactId: `artifact_managed_media_${name}`,
  name,
  mimeType,
  sizeBytes: null,
});
const read = (name: string, mimeType: string | null, text: string | Uint8Array) => {
  const phase = contentPhase(
    file(name, mimeType),
    mimeType,
    typeof text === "string" ? new TextEncoder().encode(text) : text,
  );
  if (phase.status !== "content") throw new Error(phase.status);
  return phase;
};
const scope = (
  name: string,
  mimeType: string | null,
  text: string | Uint8Array,
  view = "preview",
) => findScope(read(name, mimeType, text), view as "preview" | "source", name);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

describe("F-629 F-630: what Find and Wrap lines are offered for", () => {
  it("F-629 F-630: code and plain text, with Wrap lines for each kind of lines", () => {
    expect(scope("trail_stats.py", "text/x-python", "x = 1\n")).toEqual({
      partial: false,
      lines: "code",
      outline: false,
    });
    expect(scope("trip-notes.txt", "text/plain", "Saturday\n")).toEqual({
      partial: false,
      lines: "text",
      outline: false,
    });
  });

  it("F-629: rendered Markdown is found in, with no Wrap lines; its Source has both", () => {
    expect(scope("report.md", "text/markdown", "# Ridge\n")).toEqual({
      partial: false,
      lines: null,
      outline: true,
    });
    expect(scope("report.md", "text/markdown", "# Ridge\n", "source")).toEqual({
      partial: false,
      lines: "code",
      outline: false,
    });
  });

  it("F-629 F-632 F-650: a Word document, once read, has Find and Outline, and no Wrap lines", () => {
    const phase = read("trail-report.docx", "text/plain", "x");
    const docx = (cut: boolean) =>
      ({ ...phase, body: "docx", docx: { cut } }) as unknown as Parameters<typeof findScope>[0];
    expect(findScope(docx(false), "preview", "trail-report.docx")).toEqual({
      partial: false,
      lines: null,
      outline: true,
    });
    expect(findScope(docx(true), "preview", "trail-report.docx")?.partial).toBe(true);
  });

  it("F-629 F-630: neither for a picture, a PDF, a page's preview or a table's", () => {
    expect(scope("ridge.png", "image/png", PNG)).toBeNull();
    expect(scope("ridge.pdf", "application/pdf", "%PDF-1.4\n")).toBeNull();
    const page = "<!doctype html><p>Ridge</p>";
    expect(scope("ridge.html", "text/html", page)).toBeNull();
    expect(scope("legs.csv", "text/csv", "stop,km\nLake,0\n")).toBeNull();
    // Their Source is text, and is found in.
    expect(scope("ridge.html", "text/html", page, "source")).toEqual({
      partial: false,
      lines: "code",
      outline: false,
    });
    expect(scope("legs.csv", "text/csv", "stop,km\nLake,0\n", "source")).toEqual({
      partial: false,
      lines: "text",
      outline: false,
    });
  });

  it("F-629: a file the reader draws only the first part of is found in that part, and says so", () => {
    const long = Array.from({ length: 6_000 }, (_, n) => `line ${n}`).join("\n");
    expect(scope("field-log.txt", "text/plain", long)).toEqual({
      partial: true,
      lines: "text",
      outline: false,
    });
    expect(PART_SHOWN).toBe("In the part shown");
  });
});

describe("F-629 F-630 F-632: a workspace file opened from Files has the same tools", () => {
  const file = (text: string | null, mimeType = "text/plain", kind = "text") => ({
    kind,
    text,
    mimeType,
  });
  it("F-629 F-630: a code file and a text file have Find and Wrap lines, each kind its own", () => {
    expect(workspaceScope(file("x = 1\n", "text/x-python"), "source", "trail_stats.py")).toEqual({
      partial: false,
      lines: "code",
      outline: false,
    });
    expect(workspaceScope(file("Saturday\n"), "source", "notes.txt")).toEqual({
      partial: false,
      lines: "text",
      outline: false,
    });
  });

  it("F-629 F-632: a Markdown file has Find and Outline in Preview, Find and Wrap lines in Source", () => {
    const md = file("# Ridge\n", "text/markdown");
    expect(workspaceScope(md, "preview", "report.md")).toEqual({
      partial: false,
      lines: null,
      outline: true,
    });
    expect(workspaceScope(md, "source", "report.md")).toEqual({
      partial: false,
      lines: "code",
      outline: false,
    });
  });

  it("F-629 F-630 F-632: none in Changes, nor for a picture, a recording or a file with no text", () => {
    expect(workspaceScope(file("x\n"), "changes", "notes.txt")).toBeNull();
    expect(workspaceScope(file(null, "image/png", "image"), null, "ridge.png")).toBeNull();
    expect(workspaceScope(file(null, "audio/wav", "audio"), null, "tone.wav")).toBeNull();
    expect(workspaceScope(file(null), "source", "notes.txt")).toBeNull();
    expect(workspaceScope(null, null, "ridge.pdf")).toBeNull();
  });
});

describe("F-629: the Find key", () => {
  const key = (key: string, keys: Partial<Record<"meta" | "ctrl" | "shift" | "alt", boolean>>) => ({
    key,
    metaKey: keys.meta ?? false,
    ctrlKey: keys.ctrl ?? false,
    shiftKey: keys.shift ?? false,
    altKey: keys.alt ?? false,
  });

  it("F-629: is ⌘F on a Mac and Ctrl+F on Windows and Linux, with no other modifier", () => {
    expect(isFindKey(key("f", { meta: true }), true)).toBe(true);
    expect(isFindKey(key("F", { meta: true }), true)).toBe(true);
    expect(isFindKey(key("f", { ctrl: true }), true)).toBe(false);
    expect(isFindKey(key("f", { ctrl: true }), false)).toBe(true);
    expect(isFindKey(key("f", { meta: true }), false)).toBe(false);
    // ⇧⌘F searches the sidebar's bots; ⌥⌘F is nothing of Find's.
    expect(isFindKey(key("f", { meta: true, shift: true }), true)).toBe(false);
    expect(isFindKey(key("f", { meta: true, alt: true }), true)).toBe(false);
    expect(isFindKey(key("g", { meta: true }), true)).toBe(false);
  });
});

describe("F-629: the count", () => {
  const found = (count: number, more = false) => ({
    ranges: Array.from({ length: count }, () => ({}) as Range),
    more,
  });

  it("F-629: says nothing before a word, which match of how many, and No matches", () => {
    expect(findCount("", found(0), 0)).toBe("");
    expect(findCount("glacier", found(0), 0)).toBe("No matches");
    expect(findCount("ridge", found(12), 2)).toBe("3 of 12");
    expect(findCount("ridge", found(1_000), 999)).toBe("1,000 of 1,000");
  });

  it("F-629: past its bound says it counts the first ones only", () => {
    expect(MAX_FIND_MATCHES).toBe(1_000);
    expect(findCount("lake", found(MAX_FIND_MATCHES, true), 0)).toBe("1 of the first 1,000");
  });
});

describe("F-629 F-650: the bound in a Word document", () => {
  // Just enough of a drawn page for `findMatches`, as Node draws none: every element is a block.
  let drawn = 0;
  class Words {
    parentElement: Block | null = null;
    order = drawn++;
    data: string;
    constructor(data: string) {
      this.data = data;
    }
  }
  class Block {
    parentElement: Block | null = null;
    className: string;
    children: (Block | Words)[];
    attributes: string[];
    constructor(className: string, content: string | Block[], ...attributes: string[]) {
      this.className = className;
      this.children = typeof content === "string" ? [new Words(content)] : content;
      this.attributes = attributes;
      for (const child of this.children) child.parentElement = this;
    }
    matches(selector: string) {
      return selector.split(", ").includes(`.${this.className}`);
    }
    closest(selector: string): Block | null {
      return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
    }
    hasAttribute(name: string) {
      return this.attributes.includes(name);
    }
  }
  class Span {
    startContainer: Words | null = null;
    startOffset = 0;
    setStart(node: Words, offset: number) {
      this.startContainer = node;
      this.startOffset = offset;
    }
    setEnd() {}
    // So a sort of the matches after the bound would run, and fail here rather than throw.
    compareBoundaryPoints(_how: number, other: Span) {
      return (
        this.startContainer!.order - other.startContainer!.order ||
        this.startOffset - other.startOffset
      );
    }
  }
  const page = (...blocks: Block[]) => new Block("docx-page", blocks) as unknown as Element;
  const walk = (block: Block): (Block | Words)[] =>
    block.children.flatMap((child) => (child instanceof Block ? [child, ...walk(child)] : [child]));
  /** The block each match starts in, in the order found. */
  const blocks = (found: Found) =>
    found.ranges.map(
      (range) => (range.startContainer as unknown as Words).parentElement!.className,
    );
  beforeEach(() => {
    vi.stubGlobal("Text", Words);
    vi.stubGlobal("Element", Block);
    vi.stubGlobal("HTMLBRElement", class {});
    vi.stubGlobal("NodeFilter", { SHOW_TEXT: 4, SHOW_ELEMENT: 1 });
    vi.stubGlobal("Range", { START_TO_START: 0 });
    vi.stubGlobal("getComputedStyle", () => ({ display: "block" }));
    vi.stubGlobal("document", {
      createRange: () => new Span(),
      createTreeWalker: (root: Block) => {
        const nodes = walk(root);
        return { nextNode: () => nodes.shift() ?? null };
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("F-629 F-650: keeps the first 1,000 matches in reading order: a footer never takes the place of body text before it", () => {
    const ridges = (count: number) => "ridge ".repeat(count);
    const plain = findMatches(
      page(
        new Block("first", ridges(999)),
        new Block("second", "ridge"),
        new Block("docx-footer", "ridge"),
      ),
      "Ridge",
    );
    expect(plain.ranges).toHaveLength(MAX_FIND_MATCHES);
    expect(plain.more).toBe(true);
    expect(blocks(plain).slice(-2)).toEqual(["first", "second"]);
    // A paragraph a page splits: its words before the footer and header come before theirs.
    const split = findMatches(
      page(
        new Block("before", ridges(999), "data-continues"),
        new Block("docx-footer", "ridge"),
        new Block("docx-header", "ridge"),
        new Block("after", "ridge", "data-continued"),
      ),
      "Ridge",
    );
    expect(split.ranges).toHaveLength(MAX_FIND_MATCHES);
    expect(split.more).toBe(true);
    expect(blocks(split).slice(-2)).toEqual(["before", "docx-footer"]);
  });
});

describe("F-629: letter case is ignored", () => {
  it("F-629: without moving any match, whatever the letters", () => {
    expect(foldCase("Ridge LOOP")).toBe("ridge loop");
    // "İ" lowers to two characters: it stays as it is, so every later offset stays right.
    const text = "İzmir ridge";
    expect(foldCase(text)).toHaveLength(text.length);
    expect(foldCase(text).indexOf("ridge")).toBe(text.indexOf("ridge"));
    expect(foldCase("ÉTÉ")).toBe("été");
  });
});
