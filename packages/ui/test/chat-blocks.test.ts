// A reply's fenced blocks and a reply that arrives whole: text to paste has no name and just Copy;
// a Markdown block only for a `markdown` fence, with Source and Preview; Terminal for a shell's
// fence; a named language by its name; no line numbers anywhere in the chat. Copy's check is in
// copied.test.ts; pressing Preview and Copy in visual/chat-blocks.visual.spec.ts. Every name and
// text is invented.

import type { Bot, Run } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RunReply } from "../src/LiveTurn.tsx";
import { Markdown } from "../src/Markdown.tsx";
import { StatusLine } from "../src/StatusLine.tsx";
import { replyBlockOf } from "../src/work/CodeBlock.tsx";
import { arrivesWhole, seenWriting, WRITTEN_KEPT } from "../src/whole-reply.ts";

const md = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));
const fence = (tag: string, body: string) => md(`Here it is:\n\n\`\`\`${tag}\n${body}\n\`\`\`\n`);

describe("a reply's fenced block", () => {
  it("with no language is text to paste: no name, no head, just Copy", () => {
    const html = fence("", "Notes for the Lantern project\n\nShip the backup check first.");
    expect(html).toContain('data-testid="reply-code" data-plain="true"');
    expect(html).not.toContain("reply-code-head");
    expect(html).toContain('aria-label="Copy the text"');
    expect(html).toContain('<span class="command-word">Ship</span>');
    expect(html.replace(/<[^>]+>/g, "")).toContain("Ship the backup check first.");
    // A plain-text tag is the same text to paste.
    expect(fence("text", "Hello")).toContain('data-plain="true"');
  });

  it("is Markdown only for a markdown fence, with Source and Preview, Source first", () => {
    for (const tag of ["markdown", "md"]) {
      const html = fence(tag, "## Lantern\n\nThe [backup notes](https://example.com/notes).");
      expect(html).toContain('<span class="reply-code-name" aria-hidden="true">Markdown</span>');
      expect(html).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*data-view="source">Source</);
      expect(html).toMatch(/role="tab"[^>]*aria-selected="false"[^>]*data-view="preview">Preview</);
      const panel = /id="([^"]+)" role="tabpanel"/.exec(html)?.[1];
      expect(panel).toBeTruthy();
      const controls = Array.from(html.matchAll(/aria-controls="([^"]+)"/g), (match) => match[1]);
      expect(controls).toEqual([panel, panel]);
      expect(html).toContain(`aria-labelledby="${panel}-source"`);
      // The source is what shows, as written.
      expect(html).toContain("## Lantern");
      expect(html).toContain('aria-label="Copy the code"');
    }
    // Words that ask for Markdown are not a markdown fence: no Markdown block.
    const plain = fence("", "# As markdown, please");
    expect(plain).not.toContain("Markdown</span>");
    expect(plain).not.toContain('role="tablist"');
  });

  it("is Terminal for a shell's fence", () => {
    for (const tag of ["sh", "bash", "shell", "console"]) {
      const html = fence(tag, "du -sh /var/lib/lantern-cache");
      expect(html).toContain('<span class="reply-code-name" aria-hidden="true">Terminal</span>');
      expect(html).not.toContain('role="tablist"');
    }
  });

  it("wraps words and scrolls code: text and Markdown wrap, a command or code scrolls by keys", () => {
    for (const tag of ["", "markdown"]) {
      const html = fence(tag, "See https://example.com/lantern");
      expect(html).toContain('data-wraps="true"');
      // The panel after a tab switch can be reached by keyboard, even when the text wraps.
      if (tag === "markdown") expect(html).toMatch(/<pre tabindex="0"[^>]*role="tabpanel"/);
      else expect(html).toContain('<pre tabindex="-1">');
    }
    for (const tag of ["sh", "python"]) {
      const html = fence(tag, "curl -fsSL https://example.com/lantern");
      expect(html).not.toContain("data-wraps");
      expect(html).toContain('<pre tabindex="0">');
    }
  });

  it("names its language, or shows the tag as written", () => {
    expect(fence("python", "print('hi')")).toContain('aria-label="Python"');
    expect(fence("json", '{"a": 1}')).toContain('aria-label="JSON"');
    expect(fence("Zig", "const a = 1;")).toContain('aria-label="Zig"');
    expect(replyBlockOf("PY")).toEqual({ name: "Python", markdown: false });
    expect(replyBlockOf(null)).toEqual({ name: null, markdown: false });
    expect(replyBlockOf("md")).toEqual({ name: "Markdown", markdown: true });
  });

  it("never numbers its lines, however long", () => {
    const long = Array.from({ length: 12 }, (_, at) => `step ${at + 1}`).join("\n");
    for (const tag of ["", "python", "markdown", "sh"]) {
      const html = fence(tag, long);
      expect(html).not.toContain('class="ln"');
      expect(html).not.toContain("code-line");
      expect(html).not.toContain("data-numbered");
    }
  });
});

describe("a reply that arrives whole", () => {
  const run = (over: Partial<Run>) =>
    ({
      id: "run-lantern",
      state: "running",
      text: "Done. The disk is now at 61%.",
      textItemId: "msg-lantern",
      textComplete: false,
      ...over,
    }) as unknown as Run;
  const reply = (over: Partial<Run>) =>
    renderToStaticMarkup(createElement(RunReply, { run: run(over) }));

  it("keeps its words while they are written: three dots in their place", () => {
    const html = reply({});
    expect(html).toContain('data-testid="reply-writing"');
    expect(html).not.toContain("61%");
  });

  it("is shown whole when it is done", () => {
    const html = reply({ textComplete: true });
    expect(html).toContain("Done. The disk is now at 61%.");
    expect(html).not.toContain("reply-writing");
    // A run that ended keeps what it wrote, whole.
    expect(reply({ state: "stopped" })).toContain("61%");
  });

  it("cut short by Stop or a failure, shows its words at once, marked Incomplete unless a stop's note says so", () => {
    for (const [over, incomplete] of [
      [{ state: "failed" }, true],
      // A stop the gateway hasn't confirmed draws no "Stopped after" line.
      [{ state: "stopped", outcomeKnown: false }, true],
      // A confirmed stop's note says the reply was cut off (#2430).
      [{ state: "stopped", outcomeKnown: true }, false],
      // A turn limit ends in a card that doesn't.
      [{ state: "stopped", outcomeKnown: true, turnLimit: 10 }, true],
    ] as const) {
      const html = reply({ ...over, textComplete: false });
      expect(html).toContain("Done. The disk is now at 61%.");
      expect(html).not.toContain("reply-writing");
      expect(html.includes('data-testid="incomplete"')).toBe(incomplete);
    }
    expect(reply({ state: "completed", textComplete: true })).not.toContain(
      'data-testid="incomplete"',
    );
  });

  it("fades in once, only when it was seen being written", () => {
    expect(arrivesWhole("msg-unseen")).toBe(false);
    seenWriting("msg-seen");
    expect(arrivesWhole("msg-seen")).toBe(true);
    expect(arrivesWhole("msg-seen")).toBe(false);
  });

  it("forgets the oldest reply seen being written past the most kept, one never shown included", () => {
    for (let n = 0; n <= WRITTEN_KEPT; n++) seenWriting(`msg-kept-${n}`);
    expect(arrivesWhole("msg-kept-0")).toBe(false);
    expect(arrivesWhole(`msg-kept-${WRITTEN_KEPT}`)).toBe(true);
  });

  it("leaves the work live: the status line counts the run's actions so far", () => {
    const line = (actions: number) =>
      renderToStaticMarkup(
        createElement(StatusLine, {
          bot: { id: "otto", name: "Otto" } as Bot,
          view: {
            state: "working",
            badge: null,
            phrase: "Using the computer",
            tone: "live",
            startedAt: null,
            callId: null,
          },
          onShow: null,
          actions,
        }),
      );
    expect(line(3)).toContain("· 3 actions");
    expect(line(1)).toContain("· 1 action<");
    expect(line(0)).not.toContain("status-actions");
  });
});
