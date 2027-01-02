// A quote's place in a reply is the engine's count of the reply's own words, whatever the chat draws
// of them (#7023): the reply as the chat draws it, a selection in it, the engine's own check of what
// comes of it, and the way back to it. Every text is invented.
import { createRequire } from "node:module";
import type { ConnectionState, ReplyQuote, Transcript } from "@clawtrate/core";
import { createElement } from "react";
import type * as ReactDom from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messageQuotes } from "../../engine/src/turns/quotes.ts";
import { findInChat, findRanges } from "../src/Find.tsx";
import { Markdown } from "../src/Markdown.tsx";
import { ReplyFiles } from "../src/ReplyFiles.tsx";
import { passage, QuoteNavigation, SentReplyQuotes } from "../src/ReplyQuotes.tsx";
import { foundWords } from "../src/search/found.tsx";
import { htmlOfSelection } from "../src/rich-copy.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { cutBlocks } from "../src/work/code-lines.ts";
import { WorkLinksContext } from "../src/work/links.tsx";

// The way back's Back button is drawn beside the chat; the test renderer has no page to put it in.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<typeof ReactDom>()),
  createPortal: (children: unknown) => children,
}));

const require = createRequire(import.meta.url);
const { parseHTML } = require("../../engine/node_modules/linkedom") as {
  parseHTML(html: string): { document: Document };
};
type Drawn = {
  props: Record<string, unknown>;
  findAll(test: (node: Drawn) => boolean): Drawn[];
};
const { create, act } = require("../../../apps/mobile/node_modules/react-test-renderer") as {
  create(element: unknown): { root: Drawn; unmount(): void };
  act(work: () => void | Promise<void>): Promise<void>;
};

const GATEWAY = "0123456789abcdef".repeat(4);
const TASK = "t1";
const file = (id: string) => `clawtrate://file/${GATEWAY}/${TASK}/${id}`;
const thread = `clawtrate://thread/${GATEWAY}/t2`;
const code = Array.from({ length: 20 }, (_, i) => `bed-${i + 1} dry`).join("\n");
const block = "```\n" + code + "\n```";

/** Everything has room, and a range knows only what the measuring asks of one. */
class TestRange {
  startContainer!: Node;
  startOffset = 0;
  endContainer!: Node;
  endOffset = 0;
  texts: Node[] = [];
  setStart(node: Node, offset: number) {
    [this.startContainer, this.startOffset] = [node, offset];
  }
  setEnd(node: Node, offset: number) {
    [this.endContainer, this.endOffset] = [node, offset];
  }
  setStartBefore(node: Node) {
    this.setStart(node, 0);
  }
  setEndAfter(node: Node) {
    this.setEnd(node, 0);
  }
  selectNodeContents() {}
  getClientRects() {
    return [{ top: 0 }];
  }
  intersectsNode(node: Node) {
    const at = this.texts.indexOf(node);
    return (
      at >= this.texts.indexOf(this.startContainer) && at <= this.texts.indexOf(this.endContainer)
    );
  }
}
const kindOf = (is: (node: Node) => boolean) => ({ [Symbol.hasInstance]: is });

/** The reply drawn in a page as the chat draws it, its long blocks cut unless `whole`. */
function drawn(markdown: string, { whole = false, onOpen = () => {} } = {}) {
  const files = ["plan.pdf", "beds.txt"].map((name) => ({ artifactId: name, name }));
  const reply = renderToStaticMarkup(
    createElement(
      ThreadLinksContext.Provider,
      {
        value: {
          gatewayId: GATEWAY,
          tasks: [{ key: "t2", botId: "ada", title: "Autumn beds", updatedAt: null }],
          open: () => {},
          bot: () => null,
        },
      },
      createElement(
        WorkLinksContext.Provider,
        { value: { openArtifact: () => {} } as never },
        createElement(ReplyFiles, {
          connection: { engine: true, gatewayId: GATEWAY } as unknown as ConnectionState,
          taskKey: TASK,
          transcript: {
            sessionKey: TASK,
            items: [{ id: "i1", timestamp: 0, files }],
          } as unknown as Transcript,
          children: createElement(Markdown, { text: markdown, reply: true }),
        }),
      ),
    ),
  );
  const { document } = parseHTML(
    `<html><body><div class="msg-unit"><div class="msg" data-role="assistant"><div class="bubble">${reply}</div></div></div></body></html>`,
  );
  for (const element of document.querySelectorAll("*"))
    Object.assign(element, { checkVisibility: () => true, getClientRects: () => [{}] });
  vi.stubGlobal("Range", TestRange);
  vi.stubGlobal("NodeFilter", {
    ...{ SHOW_ELEMENT: 1, SHOW_TEXT: 4 },
    ...{ FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
  });
  for (const [name, is] of [
    ["Text", (node: Node) => node.nodeType === 3],
    ["Element", (node: Node) => node.nodeType === 1],
    ["HTMLBRElement", (node: Node) => node.nodeName === "BR"],
    ["HTMLDetailsElement", (node: Node) => node.nodeName === "DETAILS"],
  ] as const)
    vi.stubGlobal(name, kindOf(is));
  vi.stubGlobal("document", {
    createRange: () => new TestRange(),
    createTreeWalker: (root: Node, show: number) => document.createTreeWalker(root, show),
  });
  const md = document.querySelector<HTMLElement>("[data-markdown]")!;
  // What a block's own effect does once it is drawn.
  if (markdown.includes(block)) {
    const pre = [...md.querySelectorAll("pre")].find((each) =>
      each.textContent!.startsWith("bed-1 dry"),
    )!;
    if (whole) pre.querySelector("code")!.textContent = code;
    else cutBlocks.set(pre, { text: code + "\n", showAll: onOpen });
  }
  const texts: Text[] = [];
  const walk = document.createTreeWalker(md, 4);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) texts.push(node as Text);
  return {
    md,
    unit: document.querySelector<HTMLElement>(".msg-unit")!,
    /** From the first `from` to the end of the first `to`. */
    select(from: string, to: string) {
      const range = new TestRange();
      range.texts = texts;
      const [start, end] = [from, to].map((words) =>
        texts.find(({ data }) => data.includes(words))!,
      );
      range.setStart(start!, start!.data.indexOf(from));
      range.setEnd(end!, end!.data.indexOf(to) + to.length);
      return range as unknown as Range;
    },
  };
}

/** What an engine keeps of a quote of `markdown`, or why it refuses it. */
function engineTakes(markdown: string, { at, text }: { at: number; text: string }) {
  const state = {
    bot: () => ({ name: "Ada" }),
    message: () => ({ id: "m1", role: "bot", taskId: TASK, text: markdown }),
  };
  const kept = messageQuotes(state as never, { id: TASK, botId: "ada" } as never, [
    { messageId: "m1", at, text, comment: "" },
  ]);
  return typeof kept === "string" ? kept : { at: kept[0]!.at, text: kept[0]!.text };
}
const asKept = (quote: { at: number; text: string }): ReplyQuote => ({
  ...{ messageId: "m1", comment: "", from: "Ada" },
  ...{ at: quote.at, text: quote.text },
});

/** Each thing the chat draws with other words than the reply's own. */
const PARTS: [string, string][] = [
  ["a collapsed block", block],
  ["a file's path added behind its link", "Read [the notes](/srv/shared/notes.txt), please."],
  ["a file's path alone", "Read [](/srv/shared/notes.txt), please."],
  ["a file handed over, by its own words", `Print [the plan](${file("plan.pdf")}), please.`],
  ["a file handed over, by its name", `Print [beds.txt](${file("beds.txt")}), please.`],
  ["a task renamed since", `See [Spring beds](${thread}), please.`],
  ["a task by its title", `See [Autumn beds](${thread}), please.`],
  ["a footnote's number", "Prune in March[^1], please.\n\n[^1]: Not the plum."],
  ["a picture's description", "Here ![a rose](https://example.org/rose.png) it grows."],
  ["an address added behind a mail link", "Ask [the crew](mailto:crew@example.org), please."],
  ["a page shown as its preview", "```html preview\n<h1>Beds</h1>\n<p>Two</p>\n```"],
];

afterEach(() => void vi.unstubAllGlobals());

describe("a quote's place", () => {
  it("#6971: a page preview counts the leading spaces in its code before a quote", () => {
    const reply = "Start here.\n\n```html preview\n  <h1>Beds</h1>\n```\n\nWater them twice.";
    const { unit, select } = drawn(reply);
    const found = passage(unit, select("Water", "twice."), false)!;
    expect(engineTakes(reply, found)).toEqual({ at: found.at, text: "Water them twice." });
  });

  it.each(PARTS)("#7023: after %s is where the engine counts it", (_, part) => {
    const reply = `Start here.\n\n${part}\n\nWater them twice.`;
    const { unit, select } = drawn(reply);
    const found = passage(unit, select("Water", "twice."), false)!;
    expect(found.text).toBe("Water them twice.");
    expect(engineTakes(reply, found)).toEqual({ at: found.at, text: found.text });
    const back = passage(unit, asKept(found), false)!;
    expect(back.range.startContainer.nodeValue).toBe("Water them twice.");
    expect(back.folded).toEqual([]);
  });

  it("#7023: the app and the engine count one reply with all of them alike", () => {
    const reply = PARTS.map(([, part], i) => `${part}\n\nStep-${i} is done.`).join("\n\n");
    const { unit, select } = drawn(reply);
    PARTS.forEach((_, i) => {
      const found = passage(unit, select(`Step-${i} is`, `Step-${i} is done.`), false)!;
      expect(engineTakes(reply, found)).toEqual({ at: found.at, text: `Step-${i} is done.` });
    });
  });
});

describe("a selection over what the reply doesn't have as it is drawn", () => {
  const taken = (reply: string, from: string, to: string) => {
    const { unit, select } = drawn(reply);
    const found = passage(unit, select(from, to), false);
    if (found) expect(engineTakes(reply, found)).toEqual({ at: found.at, text: found.text });
    return found && { text: found.text, cut: found.cut };
  };

  it("#7023: ends before a block's hidden lines, and never joins what is around them", () => {
    const reply = `Start here.\n\n${block}\n\nWater them twice.`;
    const shown = code.split("\n").slice(0, 15).join("\n");
    expect(taken(reply, "Start", "twice.")).toEqual({ text: `Start here.\n${shown}`, cut: false });
    expect(taken(reply, "bed-14", "bed-15")).toEqual({ text: "bed-14 dry\nbed-15", cut: false });
  });

  it("#7023: ends before a file or a task drawn by another name, and takes one drawn by its own", () => {
    const plan = `Print [the plan](${file("plan.pdf")}), please.`;
    expect(taken(plan, "Print", "please.")).toEqual({ text: "Print ", cut: false });
    expect(taken(plan, "plan.pdf", "please.")).toEqual({ text: ", please.", cut: false });
    expect(taken(plan, "plan.pdf", "plan.pdf")).toBeNull();
    expect(taken(`See [Spring beds](${thread}), please.`, "See", "please.")?.text).toBe("See ");
    expect(taken(`Print [beds.txt](${file("beds.txt")}), please.`, "Print", "please.")?.text).toBe(
      "Print beds.txt, please.",
    );
  });

  it("#7023: leaves out a path, an address, a picture's description and a footnote's number, and offers nothing for one alone", () => {
    const path = "Read [the notes](/srv/shared/notes.txt), please.";
    expect(taken(path, "Read", "please.")?.text).toBe("Read the notes, please.");
    expect(taken(path, "/srv", "notes.txt")).toBeNull();
    const mail = "Ask [the crew](mailto:crew@example.org), please.";
    expect(taken(mail, "Ask", "please.")?.text).toBe("Ask the crew, please.");
    expect(taken(mail, "crew@", "example.org")).toBeNull();
    const note = "Prune in March[^1], please.\n\n[^1]: Not the plum.";
    expect(taken(note, "Prune", "please.")?.text).toBe("Prune in March, please.");
    expect(taken(note, "Not", "plum.")).toBeNull();
    expect(taken("Here ![a rose](x.png) it grows.", "Here", "grows.")?.text).toBe("Here it grows.");
  });
});

describe("a kept quote", () => {
  const reply = `Start here.\n\n${block}\n\nWater them twice.`;

  it("#7023: has the same place with its block open or collapsed", () => {
    const open = drawn(reply, { whole: true });
    const found = passage(open.unit, open.select("Water", "twice."), false)!;
    const inside = { at: code.indexOf("bed-18") + "Start here.\n".length, text: "bed-18 dry" };
    expect(engineTakes(reply, inside)).toEqual(inside);
    expect(passage(open.unit, asKept(inside), false)?.folded).toEqual([]);

    const onOpen = vi.fn();
    const cut = drawn(reply, { onOpen });
    expect(passage(cut.unit, asKept(found), false)).toMatchObject({ at: found.at, folded: [] });
    const hidden = passage(cut.unit, asKept(inside), false)!;
    expect(hidden).toMatchObject({ ...inside, folded: [onOpen] });
    // Only looking opens nothing.
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("#7023: opens the block its words are hidden in, then goes to them", async () => {
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
    vi.stubGlobal("cancelAnimationFrame", (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
    let unit!: HTMLElement;
    const onOpen = vi.fn(() => {
      unit = drawn(reply, { whole: true }).unit;
    });
    unit = drawn(reply, { onOpen }).unit;
    const lit = new Map<string, { ranges: Range[] }>();
    vi.stubGlobal("CSS", { escape: (text: string) => text, highlights: lit });
    vi.stubGlobal(
      "Highlight",
      class {
        ranges: Range[];
        constructor(...ranges: Range[]) {
          this.ranges = ranges;
        }
      },
    );
    const scroll = {
      querySelector: () => unit,
      addEventListener: () => {},
      removeEventListener: () => {},
      scrollBy: () => {},
      getBoundingClientRect: () => ({ top: 0 }),
    };
    const quote = asKept({ at: "Start here.\n".length + code.indexOf("bed-18"), text: "bed-18" });
    let renderer!: ReturnType<typeof create>;
    await act(() => {
      renderer = create(
        createElement(QuoteNavigation, {
          transcript: {
            items: [{ id: "i1", messageId: "m1" }],
            ...{ hasMore: false, status: "ready", outbox: [] },
          } as unknown as Transcript,
          loadingEarlier: false,
          askEarlier: () => false,
          onOpen: () => {},
          jumps: 0,
          children: createElement(SentReplyQuotes, { messageKey: "sent", quotes: [quote] }),
        }),
      );
    });
    try {
      const [button] = renderer.root.findAll(
        (node) => node.props["data-quote-anchor"] === "sent:0",
      );
      await act(() =>
        (button!.props.onClick as (event: unknown) => void)({
          currentTarget: { closest: () => scroll, getBoundingClientRect: () => ({ top: 200 }) },
        }),
      );
      // A frame to look and open it, and one to look again.
      for (let frame = 0; frame < 2; frame++)
        await act(() => new Promise((done) => setTimeout(done, 5)));
      expect(onOpen).toHaveBeenCalledOnce();
      const [range] = lit.get("quoted")!.ranges;
      expect(range!.startContainer.nodeValue!.slice(range!.startOffset, range!.endOffset)).toBe(
        "bed-18",
      );
      expect(renderer.root.findAll((node) => node.props.role === "status")).toEqual([]);
    } finally {
      await act(() => renderer.unmount());
    }
  });
});

it("#7170: Find ignores the screen reader heading in Main but counts visible titles and messages", () => {
  const { unit, md } = drawn("Otto checked the beds.");
  const heading = unit.ownerDocument.createElement("h1");
  heading.className = "task-line visually-hidden";
  heading.textContent = "Otto";
  unit.prepend(heading);
  // This DOM walks the requested node types but leaves the TreeWalker filter to us.
  vi.stubGlobal("document", {
    ...document,
    createTreeWalker(root: Node, show: number, filter: (node: Node) => number) {
      const walk = unit.ownerDocument.createTreeWalker(root, show);
      return {
        nextNode() {
          let node = walk.nextNode();
          while (node && filter(node) === NodeFilter.FILTER_REJECT) node = walk.nextNode();
          return node;
        },
      };
    },
  });
  const matches = findInChat(unit, "Otto");
  expect(matches).toHaveLength(1);
  expect(md.contains(matches[0]!.startContainer)).toBe(true);
  heading.textContent = "Cleo";
  expect(findInChat(unit, "Cleo")).toHaveLength(0);
  heading.classList.remove("visually-hidden");
  expect(findInChat(unit, "Cleo")).toHaveLength(1);
});

describe("what the count says of a reply", () => {
  it("#7023: is in no copy of it, is never markup, and Find reads the words as before", () => {
    const { md } = drawn(
      `Read [the notes](/srv/shared/notes.txt), print [a "&lt;img src=x&gt;" plan](${file("plan.pdf")}), ask [the crew](mailto:crew@example.org) and see [Spring beds](${thread}).`,
    );
    expect(md.querySelector("img")).toBeNull();
    expect(md.textContent).toBe(
      "Read the notes (/srv/shared/notes.txt), print plan.pdf, ask the crew (crew@example.org) and see Autumn beds.",
    );
    expect(htmlOfSelection(md as unknown as DocumentFragment, md.textContent!)).toBe(
      "<p>Read the notes (<code>/srv/shared/notes.txt</code>), print plan.pdf, ask the crew (crew@example.org) and see <strong>Autumn beds</strong>.</p>",
    );
    vi.stubGlobal("getComputedStyle", () => ({ display: "inline" }));
    for (const words of ["notes (/srv", "crew (crew@example.org) and", "print plan.pdf, ask"])
      expect(findRanges(md, words), words).toHaveLength(1);
  });
});

it("#7024: Search marks a phrase across bold text in the opened reply", () => {
  const { unit } = drawn("The **final** invoice is due.");
  vi.stubGlobal("getComputedStyle", () => ({ display: "inline" }));
  const [range] = foundWords(unit, "final invoice");
  expect(range?.startContainer.nodeValue).toBe("final");
  expect(range?.endContainer.nodeValue?.slice(0, range.endOffset)).toBe(" invoice");
});
