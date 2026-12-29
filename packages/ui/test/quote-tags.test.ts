// A quote's place counts the tags its reply shows only for an engine that takes that (#6971). The
// reply as the chat draws it, a selection in it, and the engine's own check of what comes of it.
import { createRequire } from "node:module";
import type { ReplyQuote } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messageQuotes } from "../../engine/src/turns/quotes.ts";
import { Markdown } from "../src/Markdown.tsx";
import { passage } from "../src/ReplyQuotes.tsx";
import {
  CutMarkdown,
  WholeReadsProvider,
  type CutRef,
  type WholeReads,
} from "../src/whole-text.tsx";

const { parseHTML } = createRequire(import.meta.url)("../../engine/node_modules/linkedom") as {
  parseHTML(html: string): { document: Document };
};

/** A range over the page's text, with only what the measuring asks of one. Everything has room. */
class TextRange {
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
  selectNodeContents() {}
  getClientRects() {
    return [{}];
  }
  intersectsNode(node: Node) {
    const at = this.texts.indexOf(node);
    return (
      at >= this.texts.indexOf(this.startContainer) && at <= this.texts.indexOf(this.endContainer)
    );
  }
}
const kindOf = (is: (node: Node) => boolean) => ({ [Symbol.hasInstance]: is });

/** The reply drawn in a page, and a selection from the first `from` to the end of the first `to`. */
function drawn(
  markdown: string,
  reply = renderToStaticMarkup(createElement(Markdown, { text: markdown, reply: true })),
) {
  const { document } = parseHTML(
    `<html><body><div class="msg-unit"><div class="msg" data-role="assistant"><div class="bubble">${reply}</div></div></div></body></html>`,
  );
  for (const element of document.querySelectorAll("*"))
    Object.assign(element, { checkVisibility: () => true, getClientRects: () => [{}] });
  vi.stubGlobal("Range", TextRange);
  vi.stubGlobal(
    "Element",
    kindOf((node) => node.nodeType === 1),
  );
  vi.stubGlobal("NodeFilter", { SHOW_ELEMENT: 1, SHOW_TEXT: 4 });
  vi.stubGlobal(
    "Text",
    kindOf((node) => node.nodeType === 3),
  );
  vi.stubGlobal(
    "HTMLBRElement",
    kindOf((node) => node.nodeName === "BR"),
  );
  vi.stubGlobal("document", {
    createRange: () => new TextRange(),
    createTreeWalker: (root: Node, show: number) => document.createTreeWalker(root, show),
  });
  const texts: Text[] = [];
  const walk = document.createTreeWalker(document.querySelector("[data-markdown]")!, 4);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) texts.push(node as Text);
  return {
    unit: document.querySelector<HTMLElement>(".msg-unit")!,
    select(from: string, to: string) {
      const range = new TextRange();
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
/** A reply the chat has only the start of, `text`; after Show all, with its `whole` words read. */
function drawnInPart(text: string, whole?: string) {
  const item = { blocks: [{ kind: "text", text: whole, messageId: "m1" }] };
  const read = { status: "read", item } as unknown as ReturnType<WholeReads["get"]>;
  const reads = {
    get: () => (whole === undefined ? undefined : read),
    subscribe: () => () => {},
    version: () => 0,
  } as unknown as WholeReads;
  const cut: CutRef = { itemId: "i1", messageId: "m1" };
  const children = createElement(CutMarkdown, { text, cut });
  return drawn(
    whole ?? text,
    renderToStaticMarkup(createElement(WholeReadsProvider, { reads, children })),
  );
}
/** What an engine keeps of a quote of `markdown`, or why it refuses it. */
function engineTakes(markdown: string, quote: Partial<ReplyQuote>) {
  const state = {
    bot: () => ({ name: "Ada" }),
    message: () => ({ id: "m1", role: "bot", taskId: "t1", text: markdown }),
  };
  const task = { id: "t1", botId: "ada" };
  const kept = messageQuotes(state as never, task as never, [
    { comment: "", ...quote, messageId: "m1" },
  ]);
  return typeof kept === "string" ? kept : kept[0]!;
}

const REPLY =
  "Put <Button> beside **Save**, not <!-- yet --> before.\n\n<section>Bed</section>\n\nThen press `Save` twice.";

describe("a quote in a reply with tags", () => {
  afterEach(() => void vi.unstubAllGlobals());
  const refused = "That passage doesn't match the reply.";

  it("#6971: an engine that takes the new count gets the words as the screen shows them", () => {
    const { unit, select } = drawn(REPLY);
    const across = passage(unit, select("Put", "beside"), true)!;
    expect(across).toMatchObject({ at: 0, text: "Put <Button> beside" });
    const after = passage(unit, select("press", "twice"), true)!;
    for (const { at, text } of [across, after]) {
      const kept = engineTakes(REPLY, { at, text, tags: true });
      expect(kept).toMatchObject({ at, text, tags: true });
      // The jump back finds that very place.
      expect(passage(unit, { ...(kept as ReplyQuote) }, true)).toMatchObject({ at, text });
    }
  });

  it("#6971: an engine from before gets the count it knows, and never a quote it refuses", () => {
    const { unit, select } = drawn(REPLY);
    for (const [from, to, text] of [
      ["Put", "beside", "Put beside"],
      ["beside", "before", "beside Save, not before"],
      ["before", "press", "before.\nThen press"],
      ["press", "twice", "press Save twice"],
    ] as const) {
      const found = passage(unit, select(from, to), false)!;
      expect(found.text).toBe(text);
      // Without `tags` the engine counts as one from before does.
      expect(engineTakes(REPLY, found)).toMatchObject({ at: found.at, text });
      expect(passage(unit, { ...found, messageId: "m1", comment: "" }, false)).toMatchObject({
        text,
      });
    }
    // Of a tag alone there is nothing to quote there.
    expect(passage(unit, select("Button", "Button"), false)).toBeNull();
    // Told the new count, it would refuse.
    const { at, text } = passage(unit, select("press", "twice"), true)!;
    expect(engineTakes(REPLY, { at, text })).toBe(refused);
  });

  it("#6971: a quote after a tag whose other half is past the cut of a long reply is taken", () => {
    const shown = "Mark <Row> first.\n\nThen <b>water the beds and";
    const whole = `${shown} the ferns</b> twice.`;
    const { unit, select } = drawnInPart(shown);
    const found = passage(unit, select("water", "beds"), true)!;
    expect(found).not.toHaveProperty("tags");
    expect(engineTakes(whole, found)).toMatchObject({ text: "water the beds" });
    // Counted with the tags drawn here, it is another place in the whole reply.
    const at = "Mark <Row> first.\nThen <b>".length;
    expect(engineTakes(whole, { at, text: "water the beds", tags: true })).toBe(refused);
    // One that says it counts tags is still looked for by that count.
    const quote = { messageId: "m1", comment: "", at: 5, text: "<Row> first" };
    expect(passage(unit, quote, true)).toMatchObject({ at: 5 });
  });

  it("#6971: after Show all, a quote counts the tags again, and a tag alone can be quoted", () => {
    const shown = "Mark <Row> first.";
    const whole = `${shown}\n\nThen water <Bed> twice.`;
    const part = drawnInPart(shown);
    expect(passage(part.unit, part.select("Row", "Row"), true)).toBeNull();
    const { unit, select } = drawnInPart(shown, whole);
    for (const [from, to, text] of [
      ["Bed", "Bed", "Bed"],
      ["water", "twice", "water <Bed> twice"],
    ] as const) {
      const found = passage(unit, select(from, to), true)!;
      expect(found).toMatchObject({ text, tags: true });
      expect(engineTakes(whole, found)).toMatchObject({ at: found.at, text });
    }
  });

  it("#6971: words said twice are found where they were quoted, by the count the quote names", () => {
    const reply = "Save <Row> Save <Row> Save";
    const { unit } = drawn(reply);
    const quote = { messageId: "m1", comment: "", text: "Save" };
    /** Which of the line's parts it starts in. */
    const start = (at: number, tags: boolean) => {
      const found = passage(unit, { ...quote, at }, tags);
      const node = found && (found.range as unknown as TextRange).startContainer;
      return node && [...node.parentNode!.childNodes].indexOf(node as ChildNode);
    };
    expect([start(0, true), start(11, true), start(22, true)]).toEqual([0, 2, 4]);
    expect([start(0, false), start(5, false), start(10, false)]).toEqual([0, 2, 4]);
    expect([start(5, true), start(11, false)]).toEqual([null, null]);
  });
});
