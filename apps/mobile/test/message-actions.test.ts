// What touching and holding a message offers on iPhone, apart from how it is drawn: the menu's
// choices and their order, what a reply names, a reaction on its way, and your ">" lines as block
// quotes. held-messages.test.ts draws them in the real chat.

import type { Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { REDACTED } from "../src/host/secrets.ts";
import { shownSource } from "../src/markdown.ts";
import { fullDate } from "../../../packages/ui/src/format.ts";
import { itemText, REACTIONS } from "../../../packages/ui/src/message-words.ts";
import {
  asQuote,
  messageActions,
  messageTime,
  outboxQuoteWords,
  quoteParts,
  reactsIn,
  replyingTo,
  replyQuoteInside,
  replyTarget,
  selectedText,
  shownReactions,
  withQuote,
} from "../src/presentation/message-actions.ts";
import { said, transcript } from "./fixtures/run-model.ts";

const AT = 1_800_000_000_000;
const HISTORY = [
  said("user", "u1:0", "Is the disk full? And the backups?", { timestamp: AT, messageId: "u1" }),
  said("assistant", "b1:1", [{ kind: "text", text: "It is 91% full.", messageId: "b1" }], {
    timestamp: AT + 60_000,
    messageId: "b1",
  }),
];
const shown = (more: Partial<Transcript> = {}): Transcript =>
  transcript("agent:otto:disk", HISTORY, { loadedAt: 1, ...more });

describe("a held message's menu on iPhone", () => {
  it("offers Reply, React, Copy and Select Text in that order, Reply and React only where the connection writes, React only where the gateway has reactions", () => {
    expect(messageActions({ writes: true, reacts: true })).toEqual([
      "reply",
      "react",
      "copy",
      "select",
    ]);
    expect(messageActions({ writes: true, reacts: false })).toEqual(["reply", "copy", "select"]);
    expect(messageActions({ writes: false, reacts: true })).toEqual(["copy", "select"]);
    expect(messageActions({ writes: false, reacts: false })).toEqual(["copy", "select"]);
  });

  it("knows the gateway has reactions once it has listed them for the task", () => {
    expect(reactsIn(undefined)).toBe(false);
    expect(reactsIn(shown())).toBe(false);
    expect(reactsIn(shown({ reactions: {} }))).toBe(true);
  });

  it("is headed by when the gateway stored the message, and by nothing when it didn't say", () => {
    expect(messageTime(shown(), "u1")).toBe(fullDate(AT));
    expect(messageTime(shown(), "b1")).toBe(fullDate(AT + 60_000));
    expect(messageTime(shown(), "gone")).toBe("");
  });

  it("offers the desktop's reactions", () => {
    expect(REACTIONS.map((each) => each.emoji)).toEqual(["👍", "❤️", "😂", "🎉", "👀", "🙏"]);
  });
});

describe("a reply on iPhone", () => {
  it("names the message it answers by who wrote it and its text, as Copy takes it; none for a message the history no longer shows", () => {
    expect(replyTarget(shown(), "u1", "Otto")).toEqual({
      messageId: "u1",
      sender: "You",
      text: itemText(HISTORY[0]!),
    });
    expect(replyTarget(shown(), "b1", "Otto")).toEqual({
      messageId: "b1",
      sender: "Otto",
      text: "It is 91% full.",
    });
    expect(replyTarget(shown(), "gone", "Otto")).toBeNull();
    expect(replyingTo({ sender: "Otto" })).toBe("Replying to Otto");
  });

  it("#1649: names a message brought over whose writer isn't known as Message over its quote and a message inside a sentence, never You", () => {
    const broughtOver = shown({
      items: [
        said("user", "u1:0", "Is the disk full?", { messageId: "u1", writerUnknown: true }),
        ...HISTORY.slice(1),
      ],
    });
    const asIs = (text: string) => text;
    const target = replyTarget(broughtOver, "u1", "Otto")!;
    expect(target).toEqual({
      messageId: "u1",
      sender: "Message",
      text: "Is the disk full?",
      writerUnknown: true,
    });
    expect(replyingTo(target)).toBe("Replying to a message");
    expect(outboxQuoteWords(broughtOver, "u1", "Otto", asIs)).toBe("Message: Is the disk full?");
    expect(outboxQuoteWords(broughtOver, "u1", "Otto", asIs, replyQuoteInside)).toBe(
      "a message: Is the disk full?",
    );
    expect(replyingTo(replyTarget(shown(), "u1", "Otto")!)).toBe("Replying to You");
    expect(outboxQuoteWords(shown(), "b1", "Otto", asIs, replyQuoteInside)).toBe(
      "Otto: It is 91% full.",
    );
  });

  it("still in the outbox, says what it answers as history's line will, from what this device shows", () => {
    const asIs = (text: string) => text;
    expect(outboxQuoteWords(shown(), "b1", "Otto", asIs)).toBe("Otto: It is 91% full.");
    expect(outboxQuoteWords(shown(), "gone", "Otto", asIs)).toBe(
      "A message: a message no longer shown",
    );
    // The message's text as its bubble shows it (`shownSource`).
    expect(outboxQuoteWords(shown(), "b1", "Otto", (text) => text.toUpperCase())).toBe(
      "Otto: IT IS 91% FULL.",
    );
  });
});

describe("a reaction you chose, on iPhone", () => {
  const listed = [
    { emoji: "👍", count: 2, mine: false },
    { emoji: "🎉", count: 1, mine: true },
  ];

  it("shows at once on top of the gateway's count: added to one there, or as a new badge", () => {
    expect(shownReactions(listed, [{ id: 1, emoji: "👍", remove: false }])).toEqual([
      { emoji: "👍", count: 3, mine: true },
      { emoji: "🎉", count: 1, mine: true },
    ]);
    expect(shownReactions(listed, [{ id: 1, emoji: "👀", remove: false }])).toEqual([
      ...listed,
      { emoji: "👀", count: 1, mine: true },
    ]);
    expect(shownReactions(undefined, [{ id: 1, emoji: "👀", remove: false }])).toEqual([
      { emoji: "👀", count: 1, mine: true },
    ]);
  });

  it("taken away, lowers the count, and the badge goes with the last one", () => {
    expect(
      shownReactions(
        [{ emoji: "👍", count: 2, mine: true }],
        [{ id: 1, emoji: "👍", remove: true }],
      ),
    ).toEqual([{ emoji: "👍", count: 1, mine: false }]);
    expect(shownReactions(listed, [{ id: 1, emoji: "🎉", remove: true }])).toEqual([listed[0]]);
  });

  it("already in the gateway's count, is never counted twice", () => {
    expect(shownReactions(listed, [{ id: 1, emoji: "🎉", remove: false }])).toEqual(listed);
    expect(shownReactions(listed, [{ id: 1, emoji: "👍", remove: true }])).toEqual(listed);
  });

  it("no longer on its way, as when the gateway refused it, leaves the gateway's count as it is", () => {
    expect(shownReactions(listed, [])).toEqual(listed);
  });
});

describe('F-260: a line starting with ">" on iPhone', () => {
  it("F-260: reads as a block quote in what you sent, without the mark, the lines between as written", () => {
    expect(quoteParts("Plain words")).toEqual([{ quote: false, text: "Plain words" }]);
    expect(quoteParts("> The disk is fine.\n> Mostly.\n\nAre you sure?")).toEqual([
      { quote: true, text: "The disk is fine.\nMostly." },
      { quote: false, text: "Are you sure?" },
    ]);
    expect(quoteParts("Before\n   >no space\nAfter")).toEqual([
      { quote: false, text: "Before" },
      { quote: true, text: "no space" },
      { quote: false, text: "After" },
    ]);
    // Four spaces make it code in Markdown, not a quote.
    expect(quoteParts("    > not a quote")).toEqual([{ quote: false, text: "    > not a quote" }]);
  });

  it("F-260: Add to Chat writes the words as a block quote after the draft, and what is typed next is the message's own", () => {
    expect(asQuote("one\n\ntwo\n")).toBe("> one\n>\n> two");
    expect(withQuote("", "It is 91% full.")).toBe("> It is 91% full.\n\n");
    expect(withQuote("Half a thought  \n", "It is 91% full.")).toBe(
      "Half a thought\n\n> It is 91% full.\n\n",
    );
    // What it writes reads back as the quote it was given.
    expect(quoteParts(`${withQuote("Mine", "one\n\ntwo")}Next`)).toEqual([
      { quote: false, text: "Mine" },
      { quote: true, text: "one\n\ntwo" },
      { quote: false, text: "Next" },
    ]);
  });
});

describe("F-243: Select Text on iPhone", () => {
  it("F-243: takes what is selected, either way round, and all of the text when nothing is", () => {
    expect(selectedText("It is 91% full.", { start: 6, end: 9 })).toBe("91%");
    expect(selectedText("It is 91% full.", { start: 9, end: 6 })).toBe("91%");
    expect(selectedText("It is 91% full.", { start: 4, end: 4 })).toBe("It is 91% full.");
    expect(selectedText("It is 91% full.", null)).toBe("It is 91% full.");
    expect(selectedText("It is 91% full.", { start: 10, end: 400 })).toBe("full.");
  });
});

describe("what Copy, Select Text and a reply's line take of a message on iPhone", () => {
  const SECRET = "device-token-7f3a9c2e";
  const redact = (text: string) => text.replaceAll(SECRET, REDACTED);
  const encoded = [...SECRET]
    .map((character) => `%${character.charCodeAt(0).toString(16).padStart(2, "0")}`)
    .join("");

  it("is the Markdown as written, scrubbed, its links, code and pictures kept where they carry no credential", () => {
    const text = `**See** [the report](https://example.com/r) and \`${SECRET}\`:\n\n![a chart](https://example.com/c.png)`;
    expect(shownSource(text, redact)).toBe(
      `**See** [the report](https://example.com/r) and \`${REDACTED}\`:\n\n![a chart](https://example.com/c.png)`,
    );
  });

  it("cuts a link, picture or definition whose address carries a credential, percent-encoded or as written, to what the bubble shows of it", () => {
    expect(shownSource(`See [the *report*](https://example.com/?k=${encoded}) now.`, redact)).toBe(
      "See the *report* now.",
    );
    expect(shownSource(`See [it](https://example.com/?k=${SECRET}).`, redact)).toBe("See it.");
    expect(shownSource(`A ![chart](https://example.com/c.png?k=${encoded}) here.`, redact)).toBe(
      "A chart here.",
    );
    expect(
      shownSource(`Read [the log][log].\n\n[log]: https://example.com/?k=${encoded}\n`, redact),
    ).toBe("Read [the log][log].\n\n\n");
  });

  it("scrubs a cut picture's description once it is decoded from character references, and cuts a picture inside a cut link as any other", () => {
    // `&#100;` is "d": the description as decoded is the credential.
    const alt = "&#100;evice-token-7f3a9c2e";
    expect(shownSource(`![${alt}](https://example.com/?k=${SECRET})`, redact)).toBe(REDACTED);
    expect(shownSource(`![${alt}](https://example.com/c.png?k=${encoded})`, redact)).toBe(REDACTED);
    // A linked picture, the link's address and the picture's both carrying it.
    expect(
      shownSource(
        `See [![${alt}](https://example.com/c.png?k=${encoded})](https://example.com/?k=${encoded}).`,
        redact,
      ),
    ).toBe(`See ${REDACTED}.`);
    // A picture in such a link whose own address carries none stays as written.
    expect(
      shownSource(
        `[![a chart](https://example.com/c.png)](https://example.com/?k=${encoded})`,
        redact,
      ),
    ).toBe("![a chart](https://example.com/c.png)");
    // An autolink's text is its address: carrying a credential, nothing of it is kept.
    expect(shownSource(`Log: <https://example.com/?k=${encoded}> here.`, redact)).toBe(
      "Log:  here.",
    );
    expect(shownSource(`Log: https://example.com/?k=${encoded} here.`, redact)).toBe("Log:  here.");
    expect(
      shownSource(`[&#100;evice-token-7f3a9c2e](https://example.com/?k=${encoded})`, redact),
    ).toBe("");
    // A link's own text that carries none stays as written, and so does ordinary text.
    expect(shownSource(`See [the **log**](https://example.com/?k=${encoded}).`, redact)).toBe(
      "See the **log**.",
    );
    expect(shownSource(`Plain ${encoded} text.`, redact)).toBe(`Plain ${encoded} text.`);
    // An ordinary description is unchanged.
    expect(shownSource(`![a &amp; b](https://example.com/c.png?k=${encoded})`, redact)).toBe(
      "a & b",
    );
  });
});
