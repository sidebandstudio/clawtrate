import { describe, expect, it } from "vitest";
import {
  DRAFT_DISCARD_EMOJI,
  draftDiscarded,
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
    expect(parts[0]).toEqual({ type: "text", text: "Here's one that agrees with her.\n" });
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
    plain(`Draft post\n${"a".repeat(MAX_DRAFT_BYTES)}\nEnd draft`);
    plain(`Draft post for ${"X".repeat(201)}\nShipped it.\nEnd draft`);
    plain(`Draft reply\nIn reply to Rin\n> ${"q".repeat(2049)}\nHello\nEnd draft`);
    // Within the bound in characters, past it in bytes.
    plain(`Draft post\n${"é".repeat(MAX_DRAFT_BYTES / 2)}\nEnd draft`);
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
    // Bluesky counts what a person sees as one character.
    expect(draftLength(only("Draft post for Bluesky\n👩‍👩‍👧 日本\nEnd draft"))).toEqual({
      used: 4,
      limit: 300,
    });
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
