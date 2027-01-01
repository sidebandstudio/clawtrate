// A Markdown file's Preview (#1632): emphasis nested past `MAX_MARKDOWN_NESTING` shows as its
// source, counted before anything parses and stopping as soon as it passes the bound; within the
// bound the text is parsed in a worker of its own, and what the worker gives is drawn as the text
// would be.

import { MAX_DOCX_READ_MS, MAX_MARKDOWN_NESTING, type ChatFile } from "@clawtrate/core";
import type { Nodes, Root } from "mdast";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "../src/Markdown.tsx";
import { ARTIFACT_WORDS, nestingOf } from "../src/work/artifact.ts";
import { ArtifactView, contentPhase, type ArtifactPhase } from "../src/work/ArtifactReader.tsx";
import { hasViews } from "../src/work/reader-find.ts";
import type { OfficeWorker } from "../src/work/docx/worker.ts";
import {
  parseOffThread,
  readMarkdownPhase,
  readMarkdownPreview,
} from "../src/work/markdown-preview.ts";
import { parseMarkdownTree } from "../src/work/markdown-tree.ts";

type Content = Extract<ArtifactPhase, { status: "content" }>;

const file = (name = "notes.md"): ChatFile => ({
  name,
  mimeType: "text/markdown",
  sizeBytes: null,
  artifactId: "art-1",
});

const phaseOf = (text: string, name?: string): Content => {
  const phase = contentPhase(file(name), "text/markdown", new TextEncoder().encode(text));
  if (phase.status !== "content") throw new Error("not content");
  return phase;
};

const drawn = (phase: ArtifactPhase) =>
  renderToStaticMarkup(
    createElement(ArtifactView, {
      file: file(),
      bot: "Otto",
      sender: "Otto",
      sentAt: null,
      phase,
      view: "preview",
      onView: () => {},
      wide: false,
      backLabel: "Back",
      actionNote: null,
      onBack: () => {},
      onWide: () => {},
      onDownload: () => {},
      onCopy: () => {},
      onRetry: () => {},
      onShowInChat: () => {},
      onCannotDraw: () => {},
    }),
  );

const emphasis = (levels: number, mark = "*") =>
  `${mark}a `.repeat(levels) + "x" + ` a${mark}`.repeat(levels);

/** The 262,019-character file of 32-level list lines the issue measured. */
const lists = Array.from({ length: 3_970 }, () => "- ".repeat(32) + "x").join("\n");

/** How many characters regular expressions searched while `run` ran. */
function searched(run: () => void) {
  const exec = RegExp.prototype.exec;
  let chars = 0;
  const spy = vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (
    this: RegExp,
    string: string,
  ) {
    const from = this.global || this.sticky ? this.lastIndex : 0;
    const found = exec.call(this, string);
    chars += (found ? found.index + found[0].length : string.length) - from;
    return found;
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return chars;
}

/** The deepest emphasis and strikethrough the parser makes of `markdown`. */
function parsedDepth(markdown: string) {
  let deepest = 0;
  const stack: [Nodes, number][] = [[parseMarkdownTree(markdown), 0]];
  for (let item = stack.pop(); item; item = stack.pop()) {
    const [node, above] = item;
    const depth = above + Number(["emphasis", "strong", "delete"].includes(node.type));
    deepest = Math.max(deepest, depth);
    if ("children" in node) for (const child of node.children) stack.push([child, depth]);
  }
  return deepest;
}

/** A worker stood in for, answering each text as `answer` says, or never. */
function standIn(answer: (text: string) => { ok: boolean; doc?: Root } | "never") {
  const seen = { made: 0, ended: 0, text: "" };
  const make = (): OfficeWorker<Root> => {
    seen.made += 1;
    const worker: OfficeWorker<Root> = {
      onmessage: null,
      onmessageerror: null,
      onerror: null,
      postMessage(message) {
        seen.text = new TextDecoder().decode(message);
        const said = answer(seen.text);
        if (said !== "never")
          queueMicrotask(() => worker.onmessage?.({ data: said } as MessageEvent));
      },
      terminate: () => void (seen.ended += 1),
    };
    return worker;
  };
  return { make, seen };
}

describe("#1632: emphasis nested past the bound", () => {
  it("5,000 levels of emphasis shows as its source with the nesting sentence, without throwing", () => {
    for (const deep of [
      emphasis(5_000),
      emphasis(5_000, "_"),
      emphasis(5_000, "~"),
      "*".repeat(5_000) + "x" + "*".repeat(5_000),
      "*a\n".repeat(5_000) + "x" + "\na*".repeat(5_000),
    ]) {
      const phase = phaseOf(deep);
      expect(phase.sourceOnly).toBe(true);
      expect(hasViews(phase)).toBe(false);
      const html = drawn(phase);
      expect(html).toContain(ARTIFACT_WORDS.markdownNesting);
      expect(html).toContain('class="code-view"');
      expect(html).not.toContain("<em>");
      expect(html).not.toContain("<del>");
    }
  });

  it("stops counting on a long line as soon as it passes the bound", () => {
    let furthest = 0;
    // `text` as a string whose characters read are noted, and so are those of its slices.
    const watch = (text: string, from: number): string =>
      new Proxy(new String(text), {
        get(target, key) {
          if (key === "slice")
            return (start: number, end?: number) => watch(text.slice(start, end), from + start);
          if (typeof key === "string" && /^\d+$/.test(key))
            furthest = Math.max(furthest, from + +key);
          const value = Reflect.get(target, key) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as unknown as string;
    expect(nestingOf(watch(emphasis(5_000), 0))).toBe(MAX_MARKDOWN_NESTING + 1);
    // The 33rd opener is at character 96: nothing past the next few is read.
    expect(furthest).toBeGreaterThan(96);
    expect(furthest).toBeLessThan(200);
  });

  it("reads a line of code spans that never close a few times, not once for each length", () => {
    // Runs of 1 to 722 backticks, each a length of its own, so none is closed.
    const text = Array.from({ length: 722 }, (_, n) => "`".repeat(n + 1) + "a").join("");
    expect(text.length).toBe(261_725);
    let nesting = -1;
    const read = searched(() => (nesting = nestingOf(text)));
    expect(nesting).toBe(0);
    expect(read).toBeLessThan(8 * text.length);
  });

  it("a paragraph of links keeps its Preview: what a destination holds opens no emphasis", () => {
    for (const flat of [
      "[x](/_a) ".repeat(40),
      '![p](/_a.png "t_*") [home](/~user) [w](https://example.invalid/wiki/A_(b)) '.repeat(40),
      "<https://example.invalid/_a> ".repeat(40),
      // A tag is HTML to the parser, so a long table of placeholders reads on as before.
      `| a | b |\n| - | - |\n${'| Held until <Bot>\'s turn ends | *said* <a href="/_x">x</a> |\n'.repeat(40)}`,
      Array.from({ length: 40 }, (_, n) => `[r${n}]: https://example.invalid/_${n}`).join("\n"),
    ]) {
      expect(nestingOf(flat)).toBeLessThanOrEqual(1);
      expect(phaseOf(flat).sourceOnly).toBe(false);
    }
    // Where the parser reads a destination's characters as text, they still count.
    const deep = "/*a".repeat(40) + "a*/".repeat(40);
    for (const text of [
      `](${deep})`,
      `<b title="[">](${deep})`,
      `| [ | b |\n| - | - |\n| c | ](${deep}) |`,
      `[^1](${deep})\n\n[^1]: A note.`,
      `[a](b\\c[) ](${deep})`,
      `a\n[r]: /${deep}`,
    ]) {
      expect(parsedDepth(text)).toBe(40);
      expect(nestingOf(text)).toBe(MAX_MARKDOWN_NESTING + 1);
    }
  });

  it("a flat table keeps its Preview: the parser reads each cell on its own", () => {
    const rows = Array.from({ length: 35 }, (_, n) => `| Check ${n + 1} | **Passed** |`).join("\n");
    const checklist = `| Check <!-- status --> | Result |\n| --- | --- |\n${rows}`;
    expect(parsedDepth(checklist)).toBe(1);
    expect(phaseOf(checklist).sourceOnly).toBe(false);
    // Whatever a cell leaves open, the next cell and row never see.
    for (const opener of ["`", '<b title="x', '<a title="a\\|b">', "](x"]) {
      const flat = `| a | b |\n| - | - |\n| ${opener} | y |\n${rows}`;
      expect(parsedDepth(flat)).toBe(1);
      expect(phaseOf(flat).sourceOnly).toBe(false);
    }
    // A cell's `|` ends code, and where the parser reads no table, no `|` ends anything.
    const deep = "/*a".repeat(40) + "a*/".repeat(40);
    const lines = "| *a\n".repeat(40) + "| a* |\n".repeat(40);
    for (const text of [
      `| a | b | c |\n| - | - | - |\n| \` | ${deep} | \` |`,
      `- item\n  | a | b | c |\n  | - | - | - |\n  | \` | ${deep} | \` |`,
      `> quote\n| a | b |\n| - | - |\n${lines}`,
      `[^1]: A note.\n| a | b |\n| - | - |\n${lines}`,
      `<!--\n| a | b |\n| - | - |\n| --> |\n${lines}`,
    ]) {
      expect(parsedDepth(text)).toBe(40);
      expect(nestingOf(text)).toBe(MAX_MARKDOWN_NESTING + 1);
    }
  });

  it("a flat table written without outer pipes keeps its Preview, and a deep cell is still found", () => {
    const rows = Array.from({ length: 35 }, (_, n) => `Check ${n + 1} | **Passed**`).join("\n");
    for (const checklist of [
      `Check <!-- status --> | Result\n--- | ---\n${rows}`,
      `Check <!-- status --> | Result |\n|--- | ---\n${rows}`,
      `- item\n\n  Check <!-- status --> | Result\n  :-: | --:\n${rows.replace(/^/gm, "  ")}`,
    ]) {
      expect(parsedDepth(checklist)).toBe(1);
      expect(phaseOf(checklist).sourceOnly).toBe(false);
    }
    const deep = "/*a".repeat(40) + "a*/".repeat(40);
    const lines = "*a | b\n".repeat(40) + "a* | b\n".repeat(40);
    for (const text of [
      `a | b | c\n--- | --- | ---\n\` | ${deep} | \``,
      // A `-` and a space start a list item, so the line before it is a paragraph's, not a header.
      `${"*a | ".repeat(40)}${"a* | ".repeat(40)}x\n${"- | ".repeat(80)}-`,
      // No `|` in the delimiter row: a heading, and the lines after it one paragraph.
      `a | b\n---\n${lines}`,
      // A heading or a footnote's start heads no table.
      `# a | b\n--- | ---\n${lines}`,
      `[^1]: a | b\n--- | ---\n${lines}`,
      // A break ends the table, and the lines after it are one paragraph.
      `a | b\n--- | ---\n***\n${lines}`,
    ]) {
      expect(parsedDepth(text)).toBe(40);
      expect(nestingOf(text)).toBe(MAX_MARKDOWN_NESTING + 1);
    }
  });

  it("reads a line under a table's header that ends in a long run of spaces once, not once for each split", () => {
    const text = `a | b\n--${" ".repeat(60_000)}x|`;
    const start = performance.now();
    expect(nestingOf(text)).toBe(0);
    // Read once, it takes a millisecond; once for each way to split the spaces, many seconds.
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it("a code span the parser may end elsewhere hides no emphasis", () => {
    const deep = "/*a".repeat(40) + "a*/".repeat(40);
    for (const text of [
      // It closes on a later line, so that line's closing run opens nothing here.
      `\`a\nb\` ${deep} \``,
      // Its opening run is inside a destination or a tag the parser reads first.
      `[](\`<)${deep}\``,
      `<a title="\`">${deep}\``,
      // Past a code span left open, code the parser closes closes no delimiter here.
      `\` ${"/*a ``*`` ".repeat(40)}${"a*/".repeat(40)}`,
    ]) {
      expect(parsedDepth(text)).toBe(40);
      expect(nestingOf(text)).toBe(MAX_MARKDOWN_NESTING + 1);
    }
  });

  it("counts ordinary emphasis as the parser nests it, and the bound itself is drawn", () => {
    expect(nestingOf(emphasis(MAX_MARKDOWN_NESTING))).toBe(MAX_MARKDOWN_NESTING);
    expect(phaseOf(emphasis(MAX_MARKDOWN_NESTING)).sourceOnly).toBe(false);
    expect(nestingOf("*a* ".repeat(100))).toBe(1);
    expect(nestingOf("**bold** and ~~struck~~ ".repeat(100))).toBe(2);
    expect(nestingOf("*a\nb*\n".repeat(100))).toBe(1);
    // Inside a word, an underscore is a letter; a star between spaces is a sign.
    expect(nestingOf(`${"snake_case ".repeat(100)}`)).toBe(0);
    expect(nestingOf(`${"a * ".repeat(100)}b`)).toBe(0);
    // Code, escapes and blank lines hold no open emphasis.
    expect(nestingOf("`*a` ".repeat(100))).toBe(0);
    expect(nestingOf("``*a` *b`` ".repeat(100))).toBe(0);
    expect(nestingOf("\\*a ".repeat(100))).toBe(0);
    expect(nestingOf(`\`\`\`c\n${"*p = 0;\n".repeat(100)}\`\`\`\n`)).toBe(0);
    expect(nestingOf("*a\n\n".repeat(100))).toBe(1);
    expect(nestingOf("- *a\n".repeat(100))).toBe(2);
    expect(nestingOf("# *a\n".repeat(100))).toBe(1);
    // The list file is at the bound, so it is parsed in the worker.
    expect(lists.length).toBe(262_019);
    expect(nestingOf(lists)).toBe(MAX_MARKDOWN_NESTING);
  });

  it("a file opened from Files nested past the bound starts no worker", async () => {
    const { make, seen } = standIn(() => ({ ok: true, doc: { type: "root", children: [] } }));
    const read = (text: string, wanted: () => boolean) => parseOffThread(text, wanted, make);
    expect(await readMarkdownPreview(emphasis(5_000), () => true, read)).toEqual({
      why: "too-deep",
    });
    expect(seen.made).toBe(0);
  });
});

describe("#1632: the Preview parsed in a worker", () => {
  afterEach(() => vi.useRealTimers());

  it("is parsed in a worker, ended once it answers, and drawn as the text would be", async () => {
    const text = [
      "# Report",
      "",
      "All **fine**, ~~not~~ *quite*: [site](https://example.com) [ref] and [bad](javascript:x).",
      "",
      "[ref]: https://example.org",
      "",
      "- [x] done",
      "",
      "| a | b |",
      "| - | -: |",
      "| 1 | 2 |",
      "",
      "```js",
      "const x = 1;",
      "```",
      "",
      "<b>raw</b> and ![a picture](https://example.com/p.png)",
      "",
      "Note[^1].",
      "",
      "[^1]: The note.",
    ].join("\n");
    const { make, seen } = standIn((sent) => ({ ok: true, doc: parseMarkdownTree(sent) }));
    const phase = await readMarkdownPhase(
      phaseOf(text),
      (sent, wanted) => parseOffThread(sent, wanted, make),
      () => true,
    );
    expect(seen).toEqual({ made: 1, ended: 1, text });
    expect(phase?.markdown?.children[0]?.position).toBeUndefined();
    const fromTree = drawn(phase!);
    expect(fromTree).toContain("<h1>Report</h1>");
    expect(fromTree).toBe(drawn(phaseOf(text)));
    // Drawn again from the same tree: the tree is not changed by drawing it.
    expect(drawn(phase!)).toBe(fromTree);
  });

  it("hands the list file to the worker, and drops the parse when the reader closes", async () => {
    vi.useFakeTimers();
    const { make, seen } = standIn(() => "never");
    let open = true;
    const pending = readMarkdownPhase(
      phaseOf(lists, "lists.md"),
      (text, wanted) => parseOffThread(text, wanted, make),
      () => open,
    );
    expect(seen.made).toBe(1);
    expect(seen.text).toBe(lists);
    open = false;
    await vi.advanceTimersByTimeAsync(250);
    expect(await pending).toBeNull();
    expect(seen.ended).toBe(1);
  });

  it("a file opened from Files that changes meanwhile drops the parse", async () => {
    let current = 1;
    const mine = current;
    const { make } = standIn((text) => ({ ok: true, doc: parseMarkdownTree(text) }));
    const pending = readMarkdownPreview(
      "# Old",
      () => mine === current,
      (text, wanted) => parseOffThread(text, wanted, make),
    );
    current += 1;
    expect(await pending).toBeNull();
  });

  it("shows the source with its sentence when the worker fails or passes its deadline", async () => {
    const phase = phaseOf("# Report\n");
    const failed = standIn(() => ({ ok: false }));
    const afterFail = await readMarkdownPhase(
      phase,
      (text, wanted) => parseOffThread(text, wanted, failed.make),
      () => true,
    );
    expect(failed.seen.ended).toBe(1);
    expect(afterFail?.markdown).toBeNull();
    expect(hasViews(afterFail!)).toBe(false);
    const html = drawn(afterFail!);
    expect(html).toContain(ARTIFACT_WORDS.markdownFailed.replace("'", "&#x27;"));
    expect(html).toContain('class="code-view"');
    expect(html).not.toContain("<h1>");

    vi.useFakeTimers();
    const slow = standIn(() => "never");
    const timed = readMarkdownPhase(
      phase,
      (text, wanted) => parseOffThread(text, wanted, slow.make),
      () => true,
    );
    await vi.advanceTimersByTimeAsync(MAX_DOCX_READ_MS);
    expect(slow.seen.ended).toBe(1);
    expect((await timed)?.markdown).toBeNull();
  });

  it("the Markdown drawn from a tree never parses its text", () => {
    const tree = parseMarkdownTree("# From the tree\n");
    const html = renderToStaticMarkup(createElement(Markdown, { text: "# From the text\n", tree }));
    expect(html).toContain("From the tree");
    expect(html).not.toContain("From the text");
  });
});
