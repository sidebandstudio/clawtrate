// In-place selectable Markdown for bot replies (#5845): verifies that displayed runs across
// paragraphs, formatting, links, lists, blockquotes, tables and fenced code align character-for-
// character with the engine's counted words (`replyWords` / `messageQuotes`). Every name and text
// is invented.

import { describe, expect, it } from "vitest";
import { messageQuotes } from "../../../packages/engine/src/turns/quotes.ts";
import type { StateView, Task } from "../../../packages/engine/src/types.ts";
import { passageRange, replyWords } from "../src/reply-quotes.ts";
import { buildSelectableDoc, passageFromSelection } from "../src/selectable-markdown.ts";

const REPLY = [
  "# Plan",
  "",
  "Water the **ferns** first, then check [the shed](https://example.test/shed).",
  "",
  "> Water the ferns again on Sunday.",
  "",
  "- one `pot` each",
  "- keep  them   shaded",
  "",
  "| Plant | Water |",
  "| --- | --- |",
  "| Fern | Daily |",
  "",
  "Water the ferns once more after the table.",
  "",
  "```",
  "drip --slow",
  "```",
].join("\n");

const OPTS = {
  redact: (text: string) => text,
  hasThreadLinks: false,
  hasFileLink: () => false,
};

const engineAccepts = (text: string, quotes: unknown[]) => {
  const task = { id: "task-1", botId: "bot-1" } as Task;
  const state = {
    bot: () => ({ name: "Fennel" }),
    message: (id: string) =>
      id === "m-1" ? { id, role: "bot", taskId: "task-1", text } : undefined,
  } as unknown as StateView;
  return messageQuotes(state, task, quotes);
};

const rangeOf = (haystack: string, needle: string, from = 0) => {
  const start = haystack.indexOf(needle, from);
  expect(start).toBeGreaterThanOrEqual(0);
  return { start, end: start + needle.length };
};

describe("#5845: selectable bot reply alignment", () => {
  it("merges contiguous prose, heading, blockquote and list into one selectable segment", () => {
    const doc = buildSelectableDoc(REPLY, null, OPTS);
    expect(doc.segments.map((s) => s.kind)).toEqual(["selectable", "block", "selectable", "code"]);
    const first = doc.segments[0]!;
    expect(first.kind).toBe("selectable");
    if (first.kind !== "selectable") return;
    expect(first.blocks).toHaveLength(4);
    expect(first.plain).toContain("Plan");
    expect(first.plain).toContain("Water the ferns first");
    expect(first.plain).toContain("Water the ferns again on Sunday.");
    expect(first.plain).toContain("• one pot each");
  });

  it("maps selections across bold, links, blockquotes and lists to exact engine offsets", () => {
    const doc = buildSelectableDoc(REPLY, null, OPTS);
    const seg = doc.segments[0]!;
    if (seg.kind !== "selectable") throw new Error("expected selectable");

    const passage = passageFromSelection(
      doc.words,
      seg.wordOffsets,
      rangeOf(seg.plain, "ferns first, then check the shed"),
    )!;
    expect(passage).toMatchObject({ text: "ferns first, then check the shed", cut: false });
    expect(engineAccepts(REPLY, [{ messageId: "m-1", comment: "", ...passage }])).toMatchObject([
      { text: "ferns first, then check the shed", from: "Fennel" },
    ]);

    const across = passageFromSelection(
      doc.words,
      seg.wordOffsets,
      rangeOf(seg.plain, "pot each\n• keep  them   shaded"),
    )!;
    expect(across.text).toBe("pot each\nkeep them shaded");
    expect(engineAccepts(REPLY, [{ messageId: "m-1", comment: "Check", ...across }])).toHaveLength(
      1,
    );
  });

  it("distinguishes repeated phrases inside one segment and after a non-selectable table", () => {
    const doc = buildSelectableDoc(REPLY, null, OPTS);
    const firstSeg = doc.segments[0]!;
    const afterTableSeg = doc.segments[2]!;
    if (firstSeg.kind !== "selectable" || afterTableSeg.kind !== "selectable") {
      throw new Error("expected selectable segments");
    }

    const r1 = rangeOf(firstSeg.plain, "Water the ferns");
    const r2 = rangeOf(firstSeg.plain, "Water the ferns", r1.end);
    const r3 = rangeOf(afterTableSeg.plain, "Water the ferns");

    const p1 = passageFromSelection(doc.words, firstSeg.wordOffsets, r1)!;
    const p2 = passageFromSelection(doc.words, firstSeg.wordOffsets, r2)!;
    const p3 = passageFromSelection(doc.words, afterTableSeg.wordOffsets, r3)!;

    expect(p1.at).toBe(replyWords(REPLY).words.indexOf("Water the ferns"));
    expect(p2.at).toBeGreaterThan(p1.at);
    expect(p3.at).toBeGreaterThan(p2.at);
    expect(p3.at).toBe(replyWords(REPLY).words.lastIndexOf("Water the ferns"));
    for (const p of [p1, p2, p3]) {
      expect(p.text).toBe("Water the ferns");
      expect(engineAccepts(REPLY, [{ messageId: "m-1", comment: "", ...p }])).toHaveLength(1);
      expect(passageRange(REPLY, p)).not.toBeNull();
    }
  });

  it("aligns selections inside a fenced code block after prose and tables", () => {
    const doc = buildSelectableDoc(REPLY, null, OPTS);
    const codeSeg = doc.segments[3]!;
    if (codeSeg.kind !== "code") throw new Error("expected code segment");

    const passage = passageFromSelection(
      doc.words,
      codeSeg.wordOffsets,
      rangeOf(codeSeg.text, "drip --slow"),
    )!;
    expect(passage.text).toBe("drip --slow");
    expect(engineAccepts(REPLY, [{ messageId: "m-1", comment: "", ...passage }])).toHaveLength(1);
  });

  it("returns null when selecting only decorative list bullets, whitespace or link host notes", () => {
    const md = "- item\n\nSee [docs](http://localhost:8080/page).";
    const doc = buildSelectableDoc(md, null, OPTS);
    const seg = doc.segments[0]!;
    if (seg.kind !== "selectable") throw new Error("expected selectable");

    expect(passageFromSelection(doc.words, seg.wordOffsets, rangeOf(seg.plain, "• "))).toBeNull();
    expect(
      passageFromSelection(
        doc.words,
        seg.wordOffsets,
        rangeOf(seg.plain, "(localhost:8080, this iPhone)"),
      ),
    ).toBeNull();
    expect(passageFromSelection(doc.words, seg.wordOffsets, { start: 3, end: 3 })).toBeNull();
  });

  it("marks highlighted runs when an active quote mark matches a passage", () => {
    const md = "First paragraph.\n\nSecond paragraph with target words.";
    const doc = buildSelectableDoc(md, null, OPTS);
    const seg = doc.segments[0]!;
    if (seg.kind !== "selectable") throw new Error("expected selectable");
    const passage = passageFromSelection(
      doc.words,
      seg.wordOffsets,
      rangeOf(seg.plain, "target words"),
    )!;
    const mark = passageRange(md, passage);
    const markedDoc = buildSelectableDoc(md, mark, OPTS);
    const markedSeg = markedDoc.segments[0]!;
    if (markedSeg.kind !== "selectable") throw new Error("expected selectable");
    const highlighted = markedSeg.runs
      .filter((run) => run.fill === "mark")
      .map((r) => r.text)
      .join("");
    expect(highlighted).toBe("target words");
  });

  it("preserves full spoken text across paragraphs when one paragraph has a link", () => {
    const md = "Intro line.\n\nOpen [docs](https://example.test/docs) next.";
    const doc = buildSelectableDoc(md, null, OPTS);
    const seg = doc.segments[0]!;
    if (seg.kind !== "selectable") throw new Error("expected selectable");
    expect(seg.spoken).toContain("Intro line.");
    expect(seg.spoken).toContain("example.test");
  });

  it("keeps emoji surrogate offsets intact and truncates quotes at 1,000 characters", () => {
    const emoji = "😀 hello world";
    const emojiDoc = buildSelectableDoc(emoji, null, OPTS);
    const emojiSeg = emojiDoc.segments[0]!;
    if (emojiSeg.kind !== "selectable") throw new Error("expected selectable");
    const p = passageFromSelection(
      emojiDoc.words,
      emojiSeg.wordOffsets,
      rangeOf(emojiSeg.plain, "hello"),
    )!;
    expect(p).toMatchObject({ text: "hello", cut: false });
    expect(engineAccepts(emoji, [{ messageId: "m-1", comment: "", ...p }])).toHaveLength(1);

    const long = `${"word ".repeat(300)}end`;
    const longDoc = buildSelectableDoc(long, null, OPTS);
    const longSeg = longDoc.segments[0]!;
    if (longSeg.kind !== "selectable") throw new Error("expected selectable");
    const cut = passageFromSelection(longDoc.words, longSeg.wordOffsets, {
      start: 0,
      end: longSeg.plain.length,
    })!;
    expect(cut).toMatchObject({ at: 0, cut: true });
    expect(cut.text).toHaveLength(1_000);
    expect(engineAccepts(long, [{ messageId: "m-1", comment: "", ...cut }])).toHaveLength(1);
  });

  /** Each paragraph as it stands: how far in it begins, how far in it wraps, and its words. */
  const laidOut = (text: string) => {
    const lines: [number, number, string][] = [];
    let begins = true;
    for (const segment of buildSelectableDoc(text, null, OPTS).segments) {
      if (segment.kind !== "selectable") throw new Error("not one selectable text");
      for (const run of segment.runs) {
        if (run.text === "\n") begins = true;
        else if (begins) {
          lines.push([run.firstLineHeadIndent, run.headIndent, run.text]);
          begins = false;
        } else lines.at(-1)![2] += run.text;
      }
    }
    return lines;
  };

  it("#8939: a list inside a list stands under its item, and so does an item's next paragraph", () => {
    expect(
      laidOut(
        [
          "- Backend",
          "  - API",
          "    1. sign in",
          "  - storage",
          "- Frontend",
          "",
          "  Waits for the API.",
          "",
          "After the list.",
        ].join("\n"),
      ),
    ).toEqual([
      [0, 13, "• Backend"],
      [13, 26, "• API"],
      [26, 46, "1. sign in"],
      [13, 26, "• storage"],
      [0, 13, "• Frontend"],
      [13, 13, "Waits for the API."],
      [0, 0, "After the list."],
    ]);
  });

  it("#8940: a task list shows which items are done, and a quote from it still sends", () => {
    const text = "- [x] Back up the disk\n- [ ] Test the restore\n- plain";
    const doc = buildSelectableDoc(text, null, OPTS);
    const [segment] = doc.segments;
    if (segment?.kind !== "selectable") throw new Error("not one selectable text");
    expect(segment.plain).toBe(
      "\u2611\ufe0e Back up the disk\n\u2610\ufe0e Test the restore\n• plain",
    );
    const passage = passageFromSelection(doc.words, segment.wordOffsets, {
      start: 0,
      end: segment.plain.length,
    })!;
    expect(passage.text).toBe("Back up the disk\nTest the restore\nplain");
    expect(engineAccepts(text, [{ messageId: "m-1", ...passage, comment: "" }])).toHaveLength(1);
  });

  it("#8941: a quote across an address shown beside a link is the bot's own words", () => {
    const text =
      "See [the sign-in check](/srv/ada/app/auth.ts:42) and [Ada](mailto:ada@example.com) on Friday.";
    const doc = buildSelectableDoc(text, null, OPTS);
    const [segment] = doc.segments;
    if (segment?.kind !== "selectable") throw new Error("not one selectable text");
    expect(segment.plain).toBe(
      "See the sign-in check (/srv/ada/app/auth.ts:42) and Ada (ada@example.com) on Friday.",
    );
    const passage = passageFromSelection(doc.words, segment.wordOffsets, {
      start: 0,
      end: segment.plain.length,
    })!;
    expect(passage.text).toBe("See the sign-in check and Ada on Friday.");
    expect(engineAccepts(text, [{ messageId: "m-1", ...passage, comment: "" }])).toHaveLength(1);
  });

  it("#8948: a quote from a reply with wrapped sentences, fields and tags is one the engine takes", () => {
    const text = [
      "The backup ran last night and copied every folder to the new disk, which",
      "now has 1.2 TB free on it.",
      "",
      "Disk: north",
      "State: full",
      "",
      "Press <kbd>Cmd</kbd>, or use <Button> once.<br>Then wait.",
      "",
      "<details>",
      "<summary>Then wait</summary>",
      "",
      "| Do |",
      "| --- |",
      "| Stop.<br>Then wait. |",
      "",
      "The end, then wait.",
    ].join("\n");
    const doc = buildSelectableDoc(text, null, OPTS);
    const shown = doc.segments.flatMap((each) => (each.kind === "selectable" ? [each] : []));
    expect(shown.map((each) => each.plain)).toEqual([
      "The backup ran last night and copied every folder to the new disk, which now has 1.2 TB free on it.\nDisk: north\nState: full\nPress Cmd, or use <Button> once.\nThen wait.",
      "The end, then wait.",
    ]);
    for (const [segment, words] of [
      [shown[0]!, "disk, which now has"],
      [shown[0]!, "north\nState"],
      [shown[0]!, "once.\nThen wait"],
      [shown[1]!, "then wait"],
    ] as const) {
      const passage = passageFromSelection(
        doc.words,
        segment.wordOffsets,
        rangeOf(segment.plain, words),
      )!;
      // The engine counts a single line break as a space; an explicit one as a line.
      expect(passage.text).toBe(words === "north\nState" ? "north State" : words);
      expect(engineAccepts(text, [{ messageId: "m-1", ...passage, comment: "" }])).toHaveLength(1);
      expect(passageRange(text, passage)).not.toBeNull();
    }
  });

  const oneText = (text: string, redact = OPTS.redact) => {
    const doc = buildSelectableDoc(text, null, { ...OPTS, redact });
    const [segment] = doc.segments;
    if (segment?.kind !== "selectable" || doc.segments.length > 1)
      throw new Error("not one selectable text");
    const quote = (words: string, from = 0) =>
      passageFromSelection(doc.words, segment.wordOffsets, rangeOf(segment.plain, words, from));
    return { ...segment, quote };
  };

  it("#8941: VoiceOver never reads a key the screen hides in a link's path", () => {
    const { plain, spoken } = oneText(
      "[file](/tmp/key%2D1234.txt)\n\n[site](https://example.com)",
      (text) => text.replaceAll("key-1234", "[hidden]"),
    );
    expect(plain).toBe("file (/tmp/[hidden].txt)\nsite");
    expect(spoken).toBe("file (/tmp/[hidden].txt)\nsite (example.com)");
  });

  it("#8942: a picture's words and a footnote's are never taken for the bot's same words after them", () => {
    for (const text of [
      "![Echo][pic] Echo\n\n[pic]: https://example.com/image.png",
      "![Echo](https://example.com/image.png) Echo",
      "See[^1].\n\n[^1]: Echo\n\nEcho",
      "See[^1].\n\n> [^1]: - Echo\n\nEcho",
    ]) {
      const { plain, quote } = oneText(text);
      expect.soft(quote("Echo"), text).toBeNull();
      const real = quote("Echo", plain.lastIndexOf("Echo"));
      expect.soft(real, text).toMatchObject({ text: "Echo" });
      if (!real) continue;
      expect(engineAccepts(text, [{ messageId: "m-1", ...real, comment: "" }])).toHaveLength(1);
      expect(passageRange(text, real)?.start, text).toBe(
        text.startsWith("!") ? text.indexOf(" Echo") + 1 : text.lastIndexOf("Echo"),
      );
    }
  });

  it("#9015: a line after a break stands under its list item's words, with no gap above it", () => {
    const { runs } = oneText("- one<br>two **three**\n- four\n\nEnd");
    expect(
      runs.map((run) => [run.text, run.firstLineHeadIndent, run.headIndent, run.paragraphSpacing]),
    ).toEqual([
      ["• ", 0, 13, 0],
      ["one", 0, 13, 0],
      ["\n", 0, 13, 0],
      ["two ", 13, 13, 4],
      ["three", 13, 13, 4],
      ["\n", 13, 13, 4],
      ["• ", 0, 13, 8],
      ["four", 0, 13, 8],
      ["\n", 0, 13, 8],
      ["End", 0, 0, 0],
    ]);
  });

  it("#8942: a link whose words are a picture still opens", () => {
    const { runs, links } = oneText("[![Build](https://a.example/b.png)](https://a.example/ci)");
    expect(links).toEqual([{ kind: "url", url: "https://a.example/ci" }]);
    expect(runs).toMatchObject([{ text: "Build", linkIndex: 0, underline: true }]);
  });

  it("#8947: a quote across an exponent is the bot's own words", () => {
    const text = "It holds 10<sup>3</sup> files.";
    const { plain, quote } = oneText(text);
    expect(plain).toBe("It holds 10^3 files.");
    const passage = quote("10^3 files")!;
    expect(passage.text).toBe("103 files");
    expect(engineAccepts(text, [{ messageId: "m-1", ...passage, comment: "" }])).toHaveLength(1);
  });
});
