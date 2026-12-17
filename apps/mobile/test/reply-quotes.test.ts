// Quote on iPhone: what a selection in Select Text quotes, what the composer keeps, when Send is
// offered, and where a sent quote jumps. Every passage is checked by the engine's own validator,
// so the offsets are the ones it accepts. Every name and text is invented.

import type { Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { messageQuotes } from "../../../packages/engine/src/turns/quotes.ts";
import type { StateView, Task } from "../../../packages/engine/src/types.ts";
import {
  addQuote,
  editQuote,
  quotesAt,
  removeQuote,
  takeQuotes,
  type QuotePlace,
} from "../../../packages/ui/src/quotes.ts";
import {
  passageAt,
  passageRange,
  quickSendOffered,
  QUOTE_WORDS,
  quoteJump,
  replyWords,
} from "../src/reply-quotes.ts";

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
  "```",
  "drip --slow",
  "```",
].join("\n");

const engineAccepts = (text: string, quotes: unknown[]) => {
  const task = { id: "task-1", botId: "bot-1" } as Task;
  const state = {
    bot: () => ({ name: "Fennel" }),
    message: (id: string) =>
      id === "m-1" ? { id, role: "bot", taskId: "task-1", text } : undefined,
  } as unknown as StateView;
  return messageQuotes(state, task, quotes);
};

const select = (source: string, words: string) => {
  const start = source.indexOf(words);
  return { start, end: start + words.length };
};

describe("#3224: a selection in a reply's Markdown", () => {
  it("quotes the words the engine counts, without Markdown marks or a link's target", () => {
    const passage = passageAt(REPLY, select(REPLY, "**ferns** first, then check [the shed]"));
    expect(passage).toMatchObject({ text: "ferns first, then check the shed", cut: false });
    expect(engineAccepts(REPLY, [{ messageId: "m-1", comment: "", ...passage }])).toMatchObject([
      { text: "ferns first, then check the shed", from: "Fennel" },
    ]);
  });

  it("names the second of two same phrases by its own place", () => {
    const first = passageAt(REPLY, select(REPLY, "Water the **ferns**"))!;
    const second = passageAt(REPLY, select(REPLY, "Water the ferns"))!;
    expect(first).toMatchObject({ at: replyWords(REPLY).words.indexOf("Water the ferns") });
    expect(second.text).toBe("Water the ferns");
    expect(second.at).toBeGreaterThan(first.at);
    expect(second.at).toBe(replyWords(REPLY).words.lastIndexOf("Water the ferns"));
    expect(engineAccepts(REPLY, [{ messageId: "m-1", comment: "", ...second }])).toHaveLength(1);
  });

  it("counts across blocks, lists, code and collapsed space as the engine does", () => {
    const passage = passageAt(
      REPLY,
      select(REPLY, "pot` each\n- keep  them   shaded\n\n```\ndrip"),
    )!;
    expect(passage.text).toBe("pot each\nkeep them shaded\ndrip");
    expect(engineAccepts(REPLY, [{ messageId: "m-1", comment: "Why?", ...passage }])).toHaveLength(
      1,
    );
  });

  it("keeps every character after an emoji, and finds code under its fence's language", () => {
    const emoji = "😀 hello";
    expect(passageAt(emoji, select(emoji, "hello"))).toMatchObject({ text: "hello" });
    const fenced = "```python\npython thing\n```";
    const start = fenced.indexOf("\n") + 1;
    expect(passageAt(fenced, { start, end: start + "python".length })).toMatchObject({
      text: "python",
    });
  });

  it("quotes nothing from marks or space alone", () => {
    expect(passageAt(REPLY, select(REPLY, "# "))).toBeNull();
    expect(passageAt(REPLY, select(REPLY, "(https://example.test/shed)"))).toBeNull();
    expect(passageAt(REPLY, { start: 4, end: 4 })).toBeNull();
  });

  it("cuts a long passage to the first 1,000 characters and says so", () => {
    const long = `${"word ".repeat(300)}end`;
    const passage = passageAt(long, { start: 0, end: long.length })!;
    expect(passage).toMatchObject({ at: 0, cut: true });
    expect(passage.text).toHaveLength(1_000);
    expect(engineAccepts(long, [{ messageId: "m-1", comment: "", ...passage }])).toHaveLength(1);
  });
});

describe("#3224: the composer's quotes", () => {
  const place: QuotePlace = { gatewayId: "engine-a", taskKey: "task-a" };
  const other: QuotePlace = { gatewayId: "engine-a", taskKey: "task-b" };
  const quote = (text: string) => ({
    title: "Fennel",
    where: null,
    text,
    cut: false,
    reply: { messageId: "m-1", at: 0, comment: "" },
  });

  it("adds, edits and removes quotes, keeping their order and each task's own", () => {
    expect(addQuote(place, quote("first"))).toBe("added");
    expect(addQuote(place, quote("second"))).toBe("added");
    expect(addQuote(other, quote("elsewhere"))).toBe("added");
    const [first, second] = quotesAt(place);
    editQuote(place, second!.id, "Too dry?");
    expect(quotesAt(place).map((each) => [each.text, each.reply?.comment])).toEqual([
      ["first", ""],
      ["second", "Too dry?"],
    ]);
    removeQuote(place, first!.id);
    expect(quotesAt(place).map((each) => each.text)).toEqual(["second"]);
    // Switching tasks and back finds each task's quotes where they were.
    expect(quotesAt(other).map((each) => each.text)).toEqual(["elsewhere"]);
    expect(quotesAt(place).map((each) => each.text)).toEqual(["second"]);
  });

  it("takes them for a send, and brings them back in front when it doesn't go", () => {
    const sending: QuotePlace = { gatewayId: "engine-a", taskKey: "task-c" };
    addQuote(sending, quote("second"));
    const taken = takeQuotes(sending)!;
    expect(quotesAt(sending)).toEqual([]);
    addQuote(sending, quote("added meanwhile"));
    taken.settle(false);
    expect(quotesAt(sending).map((each) => each.text)).toEqual(["second", "added meanwhile"]);
    const sent = takeQuotes(sending)!;
    sent.settle(true);
    expect(quotesAt(sending)).toEqual([]);
  });

  it("holds five at most", () => {
    for (let i = 0; i < 5; i++) addQuote(other, quote(`q${i}`));
    expect(addQuote(other, quote("one more"))).toBe("full");
  });
});

describe("#3224: when Quote offers Send", () => {
  const empty = { text: " ", files: 0, chip: false, taskKeys: 0, quotes: 0, replying: false };
  it("only with nothing else in the composer", () => {
    expect(quickSendOffered(empty)).toBe(true);
    expect(quickSendOffered({ ...empty, text: "hello" })).toBe(false);
    expect(quickSendOffered({ ...empty, files: 1 })).toBe(false);
    expect(quickSendOffered({ ...empty, chip: true })).toBe(false);
    expect(quickSendOffered({ ...empty, taskKeys: 1 })).toBe(false);
    expect(quickSendOffered({ ...empty, quotes: 1 })).toBe(false);
    expect(quickSendOffered({ ...empty, replying: true })).toBe(false);
  });
});

describe("#3224: where a sent quote jumps", () => {
  const transcript = (text: string | null, hasMore = false) =>
    ({
      status: "ready",
      hasMore,
      items:
        text === null
          ? []
          : [{ id: "i-1", role: "assistant", blocks: [{ kind: "text", text, messageId: "m-1" }] }],
    }) as unknown as Transcript;
  const second = passageAt(REPLY, select(REPLY, "Water the ferns"))!;

  it("lands on the second of two same phrases, not the first", () => {
    const jump = quoteJump(transcript(REPLY), { messageId: "m-1", ...second });
    expect(jump).toEqual({ messageId: "m-1", range: select(REPLY, "Water the ferns") });
  });

  it("highlights the exact words through Markdown marks", () => {
    const passage = passageAt(REPLY, select(REPLY, "ferns** first"))!;
    expect(passageRange(REPLY, passage)).toEqual({
      start: REPLY.indexOf("ferns**"),
      end: REPLY.indexOf("ferns**") + "ferns** first".length,
    });
  });

  it("says the original is unavailable when the reply is gone or its words changed", () => {
    expect(quoteJump(transcript(null), { messageId: "m-1", ...second })).toEqual({
      status: QUOTE_WORDS.unavailable,
    });
    const changed = REPLY.replace("Water the ferns again", "Water the roses again");
    expect(quoteJump(transcript(changed), { messageId: "m-1", ...second })).toEqual({
      status: QUOTE_WORDS.unavailable,
    });
  });

  it("never guesses: a reply not loaded yet isn't shown here", () => {
    expect(quoteJump(transcript(null, true), { messageId: "m-1", ...second })).toEqual({
      status: QUOTE_WORDS.notShown,
    });
  });
});
