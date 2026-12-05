// A Markdown file's Preview (#1632): emphasis nested past `MAX_MARKDOWN_NESTING` shows as its
// source, counted before anything parses and stopping as soon as it passes the bound; within the
// bound the text is parsed in a worker of its own, and what the worker gives is drawn as the text
// would be.

import { MAX_DOCX_READ_MS, MAX_MARKDOWN_NESTING, type ChatFile } from "@clawtrate/core";
import type { Root } from "mdast";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "../src/Markdown.tsx";
import { ARTIFACT_WORDS, nestingOf } from "../src/work/artifact.ts";
import {
  ArtifactView,
  contentPhase,
  hasViews,
  type ArtifactPhase,
} from "../src/work/ArtifactReader.tsx";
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
    const text = emphasis(5_000);
    let furthest = 0;
    const watched = new Proxy(new String(text), {
      get(target, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) furthest = Math.max(furthest, +key);
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as unknown as string;
    expect(nestingOf(watched)).toBe(MAX_MARKDOWN_NESTING + 1);
    // The 33rd opener is at character 96: nothing past the next few is read.
    expect(furthest).toBeLessThan(200);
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
