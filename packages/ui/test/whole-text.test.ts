// A message drawn only in part (#1257): it says so where it is drawn and offers the rest, Show all
// draws it whole, a failed read says why and keeps the notice, and Copy and the thread take the
// whole text, read first, or say why not and copy nothing.

import type { ClawtrateBridge, TranscriptItem } from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { messageOf, repliesTo, userCut } from "../src/Messages.tsx";
import {
  CUT_WORDS,
  CutMarkdown,
  CutNotice,
  cutOf,
  LiveCutNotice,
  PersonText,
  WholeReadsProvider,
  wholeMessageText,
  WholeTextReads,
  type WholeReads,
} from "../src/whole-text.tsx";
import { GATEWAY_CUT_NOTE, OVERSIZED_PLACEHOLDER } from "@clawtrate/core";

const WHOLE = `${"The report covers the disk, the logs and the backups. ".repeat(400)}The end.`;
const SHOWN = WHOLE.slice(0, 16_000);

const item = (role: "user" | "assistant", text: string, cut: boolean): TranscriptItem => ({
  id: `${role}-1`,
  role,
  timestamp: 1,
  model: null,
  messageId: `row-${role}`,
  blocks: [{ kind: "text", text, ...(role === "assistant" ? { messageId: `row-${role}` } : {}) }],
  ...(cut ? { cut: ["blocks[0].text"] } : {}),
});

type State = ReturnType<WholeReads["get"]>;

/** Reads as the conversation holds them, each item in `state`; `read` answers with `answer`. */
function reads(state: State, answer?: TranscriptItem | Error) {
  const asked: string[] = [];
  const value: WholeReads = {
    get: () => state,
    read: async (itemId) => {
      asked.push(itemId);
      if (!answer || answer instanceof Error) throw answer ?? new Error("none");
      return answer;
    },
    holdPlace: () => {},
    focusWhenRead: () => {},
    takeFocus: () => false,
    subscribe: () => () => {},
    version: () => 0,
  };
  return { value, asked };
}

function render(node: ReactNode, value: WholeReads) {
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {} as ClawtrateBridge,
      children: createElement(WholeReadsProvider, { reads: value, children: node }),
    }),
  );
}

const drawn = (text: string, cut: { itemId: string } | undefined, state: State) => {
  const { value } = reads(state);
  return render(
    [
      createElement(CutMarkdown, { key: "t", text, cut }),
      createElement(CutNotice, { key: "n", text, cut }),
    ],
    value,
  );
};

const cut = { itemId: "assistant-1", messageId: "row-assistant" };

describe("a message drawn only in part (#1257)", () => {
  it("a whole message shows no notice", () => {
    const html = drawn("All of it.", undefined, undefined);
    expect(html).not.toContain("cut-notice");
    expect(html).not.toContain(CUT_WORDS.showAll);
  });

  it("a cut one says so where it is drawn, with Show all", () => {
    const html = drawn(SHOWN, cut, undefined);
    expect(html).toContain(`<span>${CUT_WORDS.notice}</span>`);
    expect(CUT_WORDS.notice).toBe("Only the start of this message is shown.");
    expect(html).toMatch(/<button[^>]*data-testid="show-all"[^>]*>Show all<svg/);
    expect(html).not.toContain("cut-failed");
  });

  it("Show all is held while the read is under way", () => {
    const html = drawn(SHOWN, cut, { status: "reading" });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>Show all</);
  });

  it("read whole, it shows all of its text and no notice", () => {
    const html = drawn(SHOWN, cut, { status: "read", item: item("assistant", WHOLE, false) });
    expect(html).toContain("The end.");
    expect(html).not.toContain("cut-notice");
  });

  it("a failed read says why and keeps the notice and Show all", () => {
    const reason = "The gateway didn't answer in time.";
    const html = drawn(SHOWN, cut, { status: "failed", reason });
    expect(html).toContain(`<span>${CUT_WORDS.notice}</span>`);
    expect(html).toContain(`Couldn&#x27;t read the rest: ${reason.replace("'", "&#x27;")}`);
    expect(html).toContain(">Show all<svg");
    expect(html).not.toContain("The end.");
  });

  it("an item read whole that no longer holds the message says so", () => {
    const other = item("assistant", "Something else entirely.", false);
    const html = drawn(SHOWN, cut, { status: "read", item: other });
    expect(html).toContain(`Couldn&#x27;t read the rest: The gateway no longer has this message.`);
  });

  it("a live reply past its bound says only its start shows until it ends", () => {
    expect(renderToStaticMarkup(createElement(LiveCutNotice))).toContain(
      "Only the start shows until the reply ends.",
    );
  });
});

describe("Copy and the thread on a message drawn only in part (#1257)", () => {
  const transcript = (each: TranscriptItem) =>
    ({ items: [each], outbox: [], runs: [] }) as unknown as Parameters<typeof messageOf>[0];

  it("Copy of a bot's cut reply reads it whole first and copies all of it", async () => {
    const message = messageOf(transcript(item("assistant", SHOWN, true)), "row-assistant")!;
    expect(message.cut).toEqual({ ...cut, part: 0 });
    const { value, asked } = reads(undefined, item("assistant", WHOLE, false));
    await expect(wholeMessageText(message, value)).resolves.toBe(WHOLE);
    expect(asked).toEqual(["assistant-1"]);
  });

  it("Copy of a person's own cut message does the same", async () => {
    const own = item("user", SHOWN, true);
    expect(userCut(own)).toEqual({ itemId: "user-1" });
    const message = messageOf(transcript(own), "row-user")!;
    const { value } = reads(undefined, item("user", WHOLE, false));
    await expect(wholeMessageText(message, value)).resolves.toBe(WHOLE);
  });

  it("Copy says why when the rest can't be read, and copies nothing shortened", async () => {
    const message = messageOf(transcript(item("assistant", SHOWN, true)), "row-assistant")!;
    const { value } = reads(undefined, new Error("The gateway didn't answer in time."));
    await expect(wholeMessageText(message, value)).rejects.toThrow(
      "The gateway didn't answer in time.",
    );
  });

  it("Copy of a whole message reads nothing", async () => {
    const message = messageOf(transcript(item("assistant", "Short.", false)), "row-assistant")!;
    expect(message.cut).toBeUndefined();
    const { value, asked } = reads(undefined);
    await expect(wholeMessageText(message, value)).resolves.toBe("Short.");
    expect(asked).toEqual([]);
  });
});

describe("what the gateway cut counts as cut (#1257)", () => {
  /** A bot's reply the gateway sent only the start of: its note at its end, the block marked. */
  const clipped = (text: string): TranscriptItem => ({
    id: "assistant-1",
    role: "assistant",
    timestamp: 1,
    model: null,
    messageId: "row-assistant",
    truncated: true,
    blocks: [
      {
        kind: "text",
        text: `${text}${GATEWAY_CUT_NOTE}`,
        messageId: "row-assistant",
        clipped: true,
      },
    ],
  });
  const transcript = (each: TranscriptItem) =>
    ({ items: [each], outbox: [], runs: [] }) as unknown as Parameters<typeof messageOf>[0];

  it("a reply the gateway cut, though within the bound, says so and is never copied as whole", async () => {
    const message = messageOf(transcript(clipped(WHOLE.slice(0, 8_000))), "row-assistant")!;
    expect(message.cut).toEqual({
      itemId: "assistant-1",
      messageId: "row-assistant",
      clipped: true,
      part: 0,
    });
    const html = drawn(message.text, message.cut!, undefined);
    expect(html).toContain(`<span>${CUT_WORDS.notice}</span>`);
    // Read whole, the rest comes: Copy takes it, without the gateway's note.
    const { value } = reads(undefined, item("assistant", WHOLE, false));
    await expect(wholeMessageText(message, value)).resolves.toBe(WHOLE);
  });

  it("a whole read the gateway cut too keeps the notice, and Copy says so and copies nothing", async () => {
    const message = messageOf(transcript(clipped(WHOLE.slice(0, 8_000))), "row-assistant")!;
    const again = clipped(WHOLE.slice(0, 12_000));
    const html = drawn(message.text, message.cut!, { status: "read", item: again });
    expect(html).toContain(`<span>${CUT_WORDS.notice}</span>`);
    expect(html).toContain(
      "Couldn&#x27;t read the rest: The gateway sends only the start of this message.",
    );
    const { value } = reads(undefined, again);
    await expect(wholeMessageText(message, value)).rejects.toThrow(CUT_WORDS.gatewayCut);
  });

  it("the gateway's placeholder for a row it left out is cut", () => {
    const placeholder: TranscriptItem = {
      ...clipped(""),
      blocks: [
        {
          kind: "text",
          text: "[chat.history omitted: message too large]",
          messageId: "row-assistant",
          clipped: true,
        },
      ],
    };
    const message = messageOf(transcript(placeholder), "row-assistant")!;
    expect(message.cut).toMatchObject({ itemId: "assistant-1", clipped: true });
  });
});

describe("a whole read belongs to its opening (#1257)", () => {
  const answering = () => {
    let answer!: (item: TranscriptItem | null) => void;
    const ask = () => new Promise<TranscriptItem | null>((resolve) => (answer = resolve));
    return { ask, answer: (item: TranscriptItem | null) => answer(item) };
  };

  it("an answer that comes after the history shown changed is dropped, and Copy copies nothing", async () => {
    const { ask, answer } = answering();
    const store = new WholeTextReads(ask, "task\u0000s-A");
    const message = { role: "assistant" as const, text: SHOWN, cut };
    const copying = wholeMessageText(message, store);
    store.setSource("task\u0000s-B");
    answer(item("assistant", WHOLE, false));
    await expect(copying).rejects.toThrow(CUT_WORDS.changed);
    expect(store.get("assistant-1")).toBeUndefined();
  });

  it("an answer that comes after the conversation was left is dropped", async () => {
    const { ask, answer } = answering();
    const store = new WholeTextReads(ask, "task\u0000s-A");
    const read = store.read("assistant-1");
    store.close();
    answer(item("assistant", WHOLE, false));
    await expect(read).rejects.toThrow(CUT_WORDS.changed);
  });

  it("in its own opening, one read for many asks, and the item kept", async () => {
    const { ask, answer } = answering();
    let asked = 0;
    const store = new WholeTextReads(() => ((asked += 1), ask()), "task\u0000s-A");
    const first = store.read("assistant-1");
    const second = store.read("assistant-1");
    answer(item("assistant", WHOLE, false));
    await expect(first).resolves.toMatchObject({ id: "assistant-1" });
    await expect(second).resolves.toMatchObject({ id: "assistant-1" });
    expect(asked).toBe(1);
    expect(store.get("assistant-1")?.status).toBe("read");
  });
});

describe("a thread's replies keep their cut mark (#1257)", () => {
  it("a cut reply in a thread is marked, a bot's and a person's", () => {
    const bot: TranscriptItem = {
      ...item("assistant", SHOWN, true),
      blocks: [{ kind: "text", text: SHOWN, messageId: "row-assistant", replyToId: "root" }],
    };
    const own: TranscriptItem = {
      ...item("user", SHOWN, true),
      replyTo: { id: "root", text: null, sender: null },
    };
    const { history } = repliesTo(
      { items: [bot, own], outbox: [], runs: [] } as unknown as Parameters<typeof repliesTo>[0],
      "root",
    );
    expect(history.map((each) => each.cut)).toEqual([{ ...cut, part: 0 }, { itemId: "user-1" }]);
  });
});

describe("a whole read gives the message by what it is (#1295)", () => {
  const transcript = (each: TranscriptItem) =>
    ({ items: [each], outbox: [], runs: [] }) as unknown as Parameters<typeof messageOf>[0];
  /** A row the gateway left out: its placeholder in place of its words, marked cut. */
  const leftOut = (role: "user" | "assistant"): TranscriptItem => ({
    ...item(role, OVERSIZED_PLACEHOLDER, false),
    truncated: true,
    blocks: [
      {
        kind: "text",
        text: OVERSIZED_PLACEHOLDER,
        clipped: true,
        ...(role === "assistant" ? { messageId: "row-assistant" } : {}),
      },
    ],
  });

  for (const role of ["assistant", "user"] as const)
    it(`a ${role === "user" ? "person's" : "bot's"} row the gateway left out, read whole, shows and copies its words`, async () => {
      const message = messageOf(transcript(leftOut(role)), `row-${role}`)!;
      expect(message.text).toBe(OVERSIZED_PLACEHOLDER);
      const whole = item(role, WHOLE, false);
      const html = drawn(message.text, message.cut!, { status: "read", item: whole });
      expect(html).toContain("The end.");
      expect(html).not.toContain("cut-notice");
      const { value } = reads(undefined, whole);
      await expect(wholeMessageText(message, value)).resolves.toBe(WHOLE);
    });

  it("a row the gateway left out again on the whole read says the gateway sends only its start", async () => {
    const message = messageOf(transcript(leftOut("assistant")), "row-assistant")!;
    const again = leftOut("assistant");
    const html = drawn(message.text, message.cut!, { status: "read", item: again });
    expect(html).toContain(`<span>${CUT_WORDS.notice}</span>`);
    expect(html).toContain(
      "Couldn&#x27;t read the rest: The gateway sends only the start of this message.",
    );
    const { value } = reads(undefined, again);
    await expect(wholeMessageText(message, value)).rejects.toThrow(CUT_WORDS.gatewayCut);
  });

  it("an ordinary cut row is still told by its opening text", async () => {
    const message = messageOf(transcript(item("assistant", SHOWN, true)), "row-assistant")!;
    const other = item("assistant", `Another start. ${WHOLE}`, false);
    const html = drawn(message.text, message.cut!, { status: "read", item: other });
    expect(html).toContain(`Couldn&#x27;t read the rest: ${CUT_WORDS.gone.replace("'", "&#x27;")}`);
    const { value } = reads(undefined, other);
    await expect(wholeMessageText(message, value)).rejects.toThrow(CUT_WORDS.gone);
  });

  it("a cut part without a row id, after a part with one, reads as itself", async () => {
    const own = `${"Words of the row the gateway named. ".repeat(10)}Its end.`;
    const idless = `${"Words of a row without an id. ".repeat(600)}The idless end.`;
    const shownText = idless.slice(0, 16_000);
    const make = (second: string, cutSecond: boolean): TranscriptItem => ({
      ...item("assistant", "", false),
      blocks: [
        { kind: "text", text: own, messageId: "row-assistant" },
        { kind: "text", text: second },
      ],
      ...(cutSecond ? { cut: ["blocks[1].text"] } : {}),
    });
    const whole = make(idless, false);
    const message = {
      role: "assistant" as const,
      text: shownText,
      cut: cutOf(make(shownText, true), 1)!,
    };
    expect(message.cut).toEqual({ itemId: "assistant-1", part: 0 });
    const html = drawn(message.text, message.cut, { status: "read", item: whole });
    expect(html).toContain("The idless end.");
    const { value } = reads(undefined, whole);
    await expect(wholeMessageText(message, value)).resolves.toBe(idless);
  });

  it("of two parts of one row that begin alike, the cut second one reads as the second", async () => {
    const opening = "The same long opening of both parts. ".repeat(440);
    const first = `${opening}The first part ends here.`;
    const second = `${opening}The second part ends here.`;
    const row = (texts: string[], cutSecond: boolean): TranscriptItem => ({
      ...item("assistant", "", false),
      blocks: texts.map((text) => ({ kind: "text", text, messageId: "row-assistant" })),
      ...(cutSecond ? { cut: ["blocks[1].text"] } : {}),
    });
    const shown = row([first, opening], true);
    const whole = row([first, second], false);
    const message = { role: "assistant" as const, text: opening, cut: cutOf(shown, 1)! };
    expect(message.cut).toMatchObject({ part: 1 });
    const html = drawn(message.text, message.cut, { status: "read", item: whole });
    expect(html).toContain("The second part ends here.");
    expect(html).not.toContain("The first part ends here.");
    const { value } = reads(undefined, whole);
    await expect(wholeMessageText(message, value)).resolves.toBe(second);
  });
});

describe("#5887: tags in a person's own message", () => {
  const person = (text: string) =>
    render(createElement(PersonText, { text, bubble: (words) => words }), reads(undefined).value);

  it.each([
    ["block", "<div>Fix this title</div>", "&lt;div&gt;Fix this title&lt;/div&gt;"],
    ["inline tag", "What does <Button> do?", "What does &lt;Button&gt; do?"],
    ["unclosed tag", "<div>Still here", "&lt;div&gt;Still here"],
    ["break", "One<br>two", "One&lt;br&gt;two"],
    ["comment", "<!-- keep this -->", "&lt;!-- keep this --&gt;"],
    ["list item", "- Press <kbd>Enter</kbd>", "Press &lt;kbd&gt;Enter&lt;/kbd&gt;"],
    ["quote", "> <div>Quoted</div>", "&lt;div&gt;Quoted&lt;/div&gt;"],
    ["script", "<script>example()</script>", "&lt;script&gt;example()&lt;/script&gt;"],
  ])("#5887: a %s is plain text in the bubble", (_, text, expected) => {
    const html = person(text);
    expect(html).toContain(expected);
    expect(html).not.toMatch(/<(?:div>|button|br|kbd|script|code|pre|!--)/i);
  });

  it("#5887: a web address beside a tag stays a link", () => {
    const html = person("See <Button> at <https://example.com>");
    expect(html).toContain("&lt;Button&gt;");
    expect(html).toContain('<a href="https://example.com"');
  });

  it("#5887: only the tag inside backticks is code", () => {
    const html = person("Compare <b> with `<strong>`");
    expect(html).toContain("Compare &lt;b&gt; with ");
    expect(html).toContain("<code>&lt;strong&gt;</code>");
  });

  it("#5887: Show all draws tags and Copy takes the original message", async () => {
    const text = '> Quoting "example.md":\n> <b>Title</b>\n\nExplain <i>this</i>.';
    const whole = item("user", text, false);
    const cut = { itemId: whole.id };
    const start = text.slice(0, -5);
    const { value } = reads({ status: "read", item: whole }, whole);
    const html = render(createElement(PersonText, { text: start, cut, bubble: (w) => w }), value);
    expect(html).toContain("&lt;b&gt;Title&lt;/b&gt;");
    expect(html).toContain("Explain &lt;i&gt;this&lt;/i&gt;.");
    await expect(wholeMessageText({ role: "user", text: start, cut }, value)).resolves.toBe(text);
  });
});

describe("a person's quoted passages, drawn in part or whole (#1513)", () => {
  const QUOTED = [
    '> Quoting "[notes](https://example.com/notes).md", line 2:',
    "> See [the map](https://example.com/map) and **this**",
    "",
    `Where is it? ${"More words. ".repeat(40)}`,
  ].join("\n");
  const userCutRef = { itemId: "user-1", messageId: "row-user" };
  const person = (text: string, state: State) =>
    render(
      createElement(PersonText, {
        text,
        cut: userCutRef,
        bubble: (words: ReactNode) => createElement("div", { className: "bubble" }, words),
      }),
      reads(state).value,
    );

  it("draws its quote as text, never a link, before Show all and after it", () => {
    for (const html of [
      person(QUOTED.slice(0, 160), undefined),
      person(QUOTED.slice(0, 160), { status: "read", item: item("user", QUOTED, false) }),
    ]) {
      expect(html).not.toContain("<a ");
      expect(html).not.toContain("<strong>");
      expect(html).toContain(
        '<p class="sent-quote-from">[notes](https://example.com/notes).md · line 2</p>',
      );
      expect(html).toContain("See [the map](https://example.com/map) and **this**");
      // The words are still the person's Markdown, in their bubble, drawn in part or whole.
      expect(html).toContain('<div class="bubble"><div class="cut-text"');
    }
    expect(
      person(QUOTED.slice(0, 160), { status: "read", item: item("user", QUOTED, false) }),
    ).toContain("More words. More words.");
  });
  it("draws a quote the gateway's shortened copy ends inside as text, its note taken off (#1564)", () => {
    const passage = (title: string, words: string) =>
      [`> Quoting "${title}", lines 1–20:`, ...Array.from({ length: 20 }, () => `> ${words}`)].join(
        "\n",
      );
    const whole = [
      passage("one.md", "first passage"),
      passage("two.md", "second passage"),
      passage("three.md", "third passage"),
      `> Quoting "four.md", lines 1–3:\n> See [the map](https://example.com/map) for the loop\n> More`,
      "",
      "Which one?",
    ].join("\n\n");
    const clipped = { ...userCutRef, clipped: true };
    const draw = (text: string) =>
      render(
        createElement(PersonText, {
          text,
          cut: clipped,
          bubble: (words: ReactNode) => createElement("div", { className: "bubble" }, words),
        }),
        reads(undefined).value,
      );
    // Cut inside the fourth passage's link, as the gateway cuts a long message's copy.
    const inLink = whole.slice(0, whole.indexOf("example.com")) + GATEWAY_CUT_NOTE;
    const html = draw(inLink);
    expect(html).not.toContain("<a ");
    expect(html.match(/data-testid="sent-quote"/g)).toHaveLength(4);
    expect(html).toContain("See [the map](https://");
    expect(html).not.toContain("(truncated)");
    // Cut inside a passage's first line: the start of it is shown as text.
    const inHead = `${passage("one.md", "first")}\n\n> Quoting "[x](https://example.com/x${GATEWAY_CUT_NOTE}`;
    const head = draw(inHead);
    expect(head).not.toContain("<a ");
    expect(head).toContain('<p class="cut-quote">&gt; Quoting &quot;[x](https://example.com/x</p>');
    // A message without a quote, drawn in part, keeps the gateway's note as before.
    expect(draw(`Just words, cut here${GATEWAY_CUT_NOTE}`)).toContain("(truncated)");
  });
});
