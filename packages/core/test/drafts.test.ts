import { describe, expect, it } from "vitest";
import {
  DRAFT_DISCARD_EMOJI,
  draftDiscarded,
  drawsDraftCard,
  draftFoldedName,
  draftHead,
  draftLength,
  draftReplying,
  MAX_DRAFT_BYTES,
  splitDrafts,
  type Draft,
} from "../src/drafts.ts";

const REPLY = `Draft reply for X

In reply to Rin Okabe (@rin)

> Most apps are a chat box glued to someone else's work.
> Prove me wrong.

Fair. Mine sits on two open projects.

It says so in the readme.

End draft`;

const EMAIL = `Draft email

To: Dana Whitfield <dana@example.com>

Subject: Moving Thursday's review to 3 PM

Hi Dana,

Could we move it?

End draft`;

const only = (text: string): Draft => {
  const parts = splitDrafts(text);
  expect(parts).toHaveLength(1);
  expect(parts[0]!.type).toBe("draft");
  return (parts[0] as { draft: Draft }).draft;
};
const plain = (text: string) => expect(splitDrafts(text)).toEqual([{ type: "text", text }]);

describe("drafts in a reply", () => {
  it("makes a marked reply a draft of its kind, and keeps the words around it outside", () => {
    const parts = splitDrafts(`Here's one that agrees with her.\n\n${REPLY}\n\nWant it shorter?`);
    expect(parts.map((part) => part.type)).toEqual(["text", "draft", "text"]);
    // Each is the exact substring of the message around the block's own lines.
    expect(parts[0]).toEqual({ type: "text", text: "Here's one that agrees with her.\n\n" });
    expect(parts[2]).toEqual({ type: "text", text: "\nWant it shorter?" });
    expect((parts[1] as { draft: Draft }).draft).toEqual({
      kind: "reply",
      place: "X",
      replyTo: { name: "Rin Okabe", handle: "@rin" },
      quote: "Most apps are a chat box glued to someone else's work.\nProve me wrong.",
      to: null,
      subject: null,
      body: "Fair. Mine sits on two open projects.\n\nIt says so in the readme.",
    });
  });

  it("reads each kind's own fields, in order, with or without blank lines between", () => {
    expect(only(EMAIL)).toMatchObject({
      kind: "email",
      place: null,
      to: "Dana Whitfield <dana@example.com>",
      subject: "Moving Thursday's review to 3 PM",
      body: "Hi Dana,\n\nCould we move it?",
    });
    expect(only("Draft message for WhatsApp\nTo: Sam\nSee you at six.\nEnd draft")).toMatchObject({
      kind: "message",
      place: "WhatsApp",
      to: "Sam",
      body: "See you at six.",
    });
    expect(only("Draft post for Bluesky\n\nShipped it.\n\nEnd draft")).toMatchObject({
      kind: "post",
      body: "Shipped it.",
    });
    expect(
      only("Draft reply for the forum\nIn reply to @maya\nTen is the plan.\nEnd draft"),
    ).toMatchObject({
      replyTo: { name: null, handle: "@maya" },
      quote: null,
    });
  });

  it("keeps the draft's text exactly as written: what Copy copies", () => {
    const body = "  Indented, *not bold*, [not a link](https://example.com)  \n\n\tand a tab";
    expect(only(`Draft post\n\n${body}\n\nEnd draft`).body).toBe(body);
    expect(only("Draft post\r\nOne\r\nTwo\r\nEnd draft\r\n").body).toBe("One\r\nTwo");
  });

  it("leaves anything not exactly a draft's shape as ordinary text", () => {
    for (const text of [
      // No end, or no text.
      "Draft post for X\n\nShipped it.",
      "Draft post for X\n\nEnd draft",
      // A kind it doesn't know, or a different spelling.
      "Draft tweet for X\nShipped it.\nEnd draft",
      "draft post for X\nShipped it.\nEnd draft",
      "Draft Post\nShipped it.\nEnd draft",
      // A field missing, out of order, or empty.
      "Draft email\nSubject: Hi\nTo: Dana\nHello\nEnd draft",
      "Draft email\nTo: Dana\nHello\nEnd draft",
      "Draft message\nHello\nEnd draft",
      "Draft reply\n> the post\nHello\nEnd draft",
      "Draft email\nTo: \nSubject: Hi\nHello\nEnd draft",
      // A header-shaped line straight after the fields: the fields are these and no others.
      "Draft email\nTo: Dana\nSubject: Hi\nCc: Sam\n\nHello\nEnd draft",
      "Draft message\nTo: Sam\nFrom: Otto\nHello\nEnd draft",
      // Quoted or indented, or inside a fenced block.
      "> Draft post\n> Shipped it.\n> End draft",
      "  Draft post\n  Shipped it.\n  End draft",
      "```\nDraft post\nShipped it.\nEnd draft\n```",
      "~~~text\nDraft post\nShipped it.\nEnd draft\n~~~",
      // Bold on one side only.
      "**Draft post\nShipped it.\nEnd draft",
    ])
      plain(text);
  });

  it("leaves a nested or oversized block, or an oversized field, as ordinary text", () => {
    plain("Draft post\nDraft post\nShipped it.\nEnd draft");
    // A line that only begins like an opening counts for nesting: a refused outer opening still
    // holds the inner one, and all of it is text.
    plain(`Draft post for ${"X".repeat(201)}\nDraft post\nShipped it.\nEnd draft`);
    plain("Draft tweet for X\nDraft post\nShipped it.\nEnd draft");
    // A fence between a refused outer opening and a whole inner draft: still all text.
    plain("Draft post\n```\ncode\n```\nDraft post\nShipped it.\nEnd draft");
    plain(`Draft post\n${"a".repeat(MAX_DRAFT_BYTES)}\nEnd draft`);
    plain(`Draft post for ${"X".repeat(201)}\nShipped it.\nEnd draft`);
    plain(`Draft reply\nIn reply to Rin\n> ${"q".repeat(2049)}\nHello\nEnd draft`);
    // Within the bound in characters, past it in bytes.
    plain(`Draft post\n${"é".repeat(MAX_DRAFT_BYTES / 2)}\nEnd draft`);
  });

  it("keeps a colon later in a body as the body's", () => {
    expect(only("Draft email\nTo: Dana\nSubject: Hi\n\nNote: it moved.\nEnd draft").body).toBe(
      "Note: it moved.",
    );
    expect(only("Draft post\nNote: it moved.\nEnd draft").body).toBe("Note: it moved.");
  });

  it("takes no field holding a hidden character, so none can turn the card's words round", () => {
    plain("Draft reply for X\nIn reply to Rin ‮nikfo\nHello\nEnd draft");
    plain("Draft message for X\nTo: Sam\u0007\nHello\nEnd draft");
    plain("Draft post for X Y\nHello\nEnd draft");
    // An emoji's joiner is part of a name.
    expect(only("Draft message\nTo: 👩‍👩‍👧 Family\nHello\nEnd draft").to).toBe("👩‍👩‍👧 Family");
  });

  it("takes a block whose first and last lines are bold, and only those shapes", () => {
    expect(only("**Draft post for X**\nShipped it.\n**End draft**").place).toBe("X");
  });

  it("draws several drafts in a reply as several parts, in order", () => {
    const parts = splitDrafts(`${REPLY}\n\nOr:\n\n${EMAIL}`);
    expect(parts.map((part) => part.type)).toEqual(["draft", "text", "draft"]);
  });

  it("returns a message with no line that begins like an opening as that very string", () => {
    for (const text of [
      "Nothing here.",
      "",
      "A Draft post mid-line.\nEnd draft",
      "x".repeat(20_000),
    ]) {
      const parts = splitDrafts(text);
      expect(parts).toHaveLength(1);
      expect((parts[0] as { text: string }).text).toBe(text);
    }
  });

  it("keeps the text around a draft byte for byte, indentation and line breaks included", () => {
    const before = "Here:\r\n\n";
    const after = "\n    [an example](https://example.com)\n\n  trailing  ";
    const parts = splitDrafts(`${before}Draft post\nShipped.\nEnd draft\n${after}`);
    expect(parts).toEqual([
      { type: "text", text: before },
      expect.objectContaining({ type: "draft" }),
      { type: "text", text: after },
    ]);
  });

  it("reads any message in time linear in its length", () => {
    const long = 20_000;
    const shapes = [
      `a${" ".repeat(long - 2)}b`,
      `${"x \t".repeat(long / 3)}\nEnd draft`,
      "Draft \t  \n".repeat(long / 10),
      `${"Draft post for X  \t\n".repeat(long / 40)}End draft`,
      `Draft post for ${" ".repeat(long)}x\nEnd draft`,
      `**Draft post for ${"*".repeat(long)}\nEnd draft`,
      `Draft reply\nIn reply to ${"( @a".repeat(long / 4)})\nHi\nEnd draft`,
    ];
    const started = Date.now();
    for (let n = 0; n < 200; n += 1) splitDrafts(shapes[n % shapes.length]!);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("reads a text with nothing marked as one text part", () => {
    plain("Nothing here.\nEnd draft");
    plain("");
  });
});

describe("a draft card's words", () => {
  const reply = only(REPLY);
  const email = only(EMAIL);
  it("names what the draft is and where it goes", () => {
    expect(draftHead(reply)).toBe("Reply on X");
    expect(draftHead(email)).toBe("Email");
    expect(draftReplying(reply)).toBe("replying to @rin");
    expect(draftReplying(email)).toBeNull();
    expect(draftFoldedName(reply)).toBe("reply to @rin");
    expect(draftFoldedName(email)).toBe("email to Dana Whitfield <dana@example.com>");
    expect(draftFoldedName(only("Draft post for Bluesky\nHi\nEnd draft"))).toBe("post on Bluesky");
  });

  it("shows no count for X where a domain is written with no scheme, never one that may be short", () => {
    for (const body of ["Read example.com today", "mail sam@example.org", "HTTPS://example.com"])
      expect(draftLength(only(`Draft post for X\n${body}\nEnd draft`))).toBeNull();
    // Only X turns those into links: Bluesky still counts.
    expect(draftLength(only("Draft post for Bluesky\nexample.com\nEnd draft"))).toEqual({
      used: 11,
      limit: 300,
    });
    // Sentences, initials and numbers are not domains.
    expect(draftLength(only("Draft post for X\nShipped. Next, i.e. v1.2\nEnd draft"))).toEqual({
      used: 24,
      limit: 280,
    });
  });

  it("looks a place up only among the places it names, never on an object", () => {
    for (const place of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      const draft = only(`Draft post for ${place}\nHi\nEnd draft`);
      expect(draftLength(draft)).toBeNull();
    }
  });

  it("counts characters only where the place has a limit, as the place counts them", () => {
    expect(draftLength(reply)).toEqual({ used: 64, limit: 280 });
    expect(draftLength(email)).toBeNull();
    expect(draftLength(only("Draft post for the forum\nHi\nEnd draft"))).toBeNull();
    // X: a link is 23, an emoji 2, a character outside its light ranges 2.
    expect(
      draftLength(only("Draft post for X\nhi https://example.com/a/long/path 🦀 日本\nEnd draft")),
    ).toEqual({
      used: 3 + 23 + 1 + 2 + 1 + 4,
      limit: 280,
    });
    // In NFC: a letter and its combining accent are one character.
    expect(draftLength(only("Draft post for X\ncafe\u0301\nEnd draft"))).toEqual({
      used: 4,
      limit: 280,
    });
    // A keycap is one emoji.
    expect(draftLength(only("Draft post for X\n1\uFE0F\u20E3\nEnd draft"))).toEqual({
      used: 2,
      limit: 280,
    });
    // Punctuation after a link is counted beside it.
    expect(
      draftLength(
        only("Draft post for X\nSee https://example.com/a. (https://example.com/b)\nEnd draft"),
      ),
    ).toEqual({ used: 4 + 23 + 2 + 1 + 23 + 1, limit: 280 });
    // Bluesky counts what a person sees as one character.
    expect(draftLength(only("Draft post for Bluesky\n👩‍👩‍👧 日本\nEnd draft"))).toEqual({
      used: 4,
      limit: 300,
    });
  });
});

describe("a message that draws a draft card", () => {
  it("is a bot's, drawn whole, holding a draft: nothing else draws one or hides its badge", () => {
    const text = "Draft post\nShipped.\nEnd draft";
    expect(drawsDraftCard({ role: "assistant", text })).toBe(true);
    expect(drawsDraftCard({ role: "user", text })).toBe(false);
    expect(drawsDraftCard({ role: "assistant", text, cut: { itemId: "i" } })).toBe(false);
    expect(drawsDraftCard({ role: "assistant", text: "No draft here." })).toBe(false);
  });
});

describe("a discarded draft", () => {
  it("is the person's own discard reaction on its message, and nobody else's", () => {
    expect(draftDiscarded(undefined)).toBe(false);
    expect(draftDiscarded([{ emoji: DRAFT_DISCARD_EMOJI, count: 1, mine: true }])).toBe(true);
    expect(draftDiscarded([{ emoji: DRAFT_DISCARD_EMOJI, count: 1, mine: false }])).toBe(false);
    expect(draftDiscarded([{ emoji: "👍", count: 1, mine: true }])).toBe(false);
  });
});
