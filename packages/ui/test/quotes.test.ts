// "Ask about this" (#1370): the chip a selection makes above the message field, removing one,
// several up to the bound, the message they are sent in, that they stay with the task and gateway
// they were made in, through a reconnect and a send that didn't go, and the quiet block a sent
// message shows them in.

import {
  MAX_MESSAGE_CHARS,
  MAX_QUOTED_DRAFTS,
  MAX_QUOTES,
  quoteOf,
  splitQuotes,
  type MenuRow,
  type Quote,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { composedText, quotesRefusal } from "../src/Composer.tsx";
import { forgetWords } from "../src/kept-drafts.ts";
import { leadingCommand } from "../src/menu-rows.ts";
import {
  addQuote,
  bindQuotes,
  bringBack,
  dropQuotes,
  keepQuoteComment,
  quoteComment,
  recalled,
  onQuotes,
  quotesAt,
  removeQuote,
  takeQuotes,
  type QuotePlace,
} from "../src/quotes.ts";
import { QuoteChips, QuotedText, QUOTE_WORDS } from "../src/SentQuotes.tsx";
import { ASK_WORDS } from "../src/work/ask-about-this.tsx";

let gateways = 0;
/** A task on a gateway of this test's own, so no test sees another's passages. */
const placeOf = (taskKey = "agent:otto:disk"): QuotePlace => ({
  gatewayId: `gateway-${++gateways}`,
  taskKey,
});
const passage = (text: string, where: string | null = "line 3"): Quote =>
  quoteOf(text, "disk-report.md", where)!;
const texts = (place: QuotePlace) => quotesAt(place).map((quote) => quote.text);
const chips = (place: QuotePlace) =>
  renderToStaticMarkup(createElement(QuoteChips, { quotes: quotesAt(place), onRemove: () => {} }));

describe("Ask about this", () => {
  it("#5912: a comment waits for its own passage and session without adding a quote", () => {
    const place = { ...placeOf(), sessionId: "first" };
    const first = { messageId: "reply", at: 4, text: "here", cut: false };
    const again = { ...first, at: 14 };
    keepQuoteComment(place, first, "Start slowly");
    keepQuoteComment(place, again, "Now faster");
    expect(quotesAt(place)).toEqual([]);
    expect(quoteComment(place, first)).toBe("Start slowly");
    expect(quoteComment(place, again)).toBe("Now faster");
    expect(quoteComment(place, { ...first, messageId: "another" })).toBe("");
    expect(quoteComment(place, { ...first, text: "near" })).toBe("");
    expect(quoteComment({ ...place, taskKey: "other" }, first)).toBe("");
    expect(quoteComment({ ...place, gatewayId: "other" }, first)).toBe("");
    expect(quoteComment({ ...place, sessionId: "next" }, first)).toBe("");
    keepQuoteComment(place, first, "");
    expect(quoteComment(place, first)).toBe("");
    expect(quoteComment(place, again)).toBe("Now faster");
    forgetWords(place.gatewayId, place.taskKey);
    expect(quoteComment(place, again)).toBe("");
  });

  it("#5912: a full draft keeps the comment until the quote goes in once", () => {
    const place = placeOf();
    const part = { messageId: "reply", at: 12, text: "the end", cut: false };
    keepQuoteComment(place, part, "Finish here");
    const quote = {
      title: "Otto",
      where: null,
      text: part.text,
      cut: part.cut,
      reply: { messageId: part.messageId, at: part.at, comment: "Finish here" },
    };
    for (let at = 0; at < MAX_QUOTES; at += 1) addQuote(place, passage(`p${at}`));
    expect(addQuote(place, quote)).toBe("full");
    expect(quoteComment(place, part)).toBe("Finish here");
    removeQuote(place, quotesAt(place)[0]!.id);
    expect(addQuote(place, quote)).toBe("added");
    expect(quoteComment(place, part)).toBe("");
    expect(quotesAt(place).filter((each) => each.reply?.comment === "Finish here")).toHaveLength(1);
  });

  it("makes a chip with the item, where in it and the selection's first words, which can be removed", () => {
    const place = placeOf();
    expect(addQuote(place, passage("Photos: 212 GB\nBackups: 96 GB", "lines 3–4"))).toBe("added");
    const html = chips(place);
    expect(html).toContain(`aria-label="${QUOTE_WORDS.list}"`);
    expect(html).toContain(
      '<b>disk-report.md</b><span title="lines 3–4">lines 3–4</span><q>Photos: 212 GB Backups: 96 GB</q>',
    );
    expect(html).toContain('aria-label="Remove the quote of lines 3–4 from disk-report.md"');
    // A passage from rendered Markdown has no lines to name.
    const other = placeOf();
    addQuote(other, passage("Photos grew the most.", null));
    expect(chips(other)).toContain("<b>disk-report.md</b><q>Photos grew the most.</q>");
    // Without a place, Remove is named by the passage's first words.
    expect(chips(other)).toContain(
      'aria-label="Remove the quote “Photos grew the most.” from disk-report.md"',
    );
    // A long selection is cut, and the composer says so.
    const long = placeOf();
    addQuote(long, passage("x".repeat(1_200)));
    expect(chips(long)).toContain(`<p class="quote-note">${QUOTE_WORDS.cut}</p>`);
    expect(QUOTE_WORDS.cut).toBe("A long selection is cut to its first 1,000 characters.");
    expect(chips(place)).not.toContain("quote-note");
  });

  it("collects several in the order chosen, each removable on its own", () => {
    const place = placeOf();
    for (const text of ["one", "two", "three"]) addQuote(place, passage(text));
    expect(texts(place)).toEqual(["one", "two", "three"]);
    removeQuote(place, quotesAt(place)[1]!.id);
    expect(texts(place)).toEqual(["one", "three"]);
    removeQuote(place, quotesAt(place)[0]!.id);
    removeQuote(place, quotesAt(place)[0]!.id);
    expect(quotesAt(place)).toEqual([]);
    expect(chips(place)).toBe("");
  });

  it("#1593: tells apart passages from one item by their places: drawn as strongly as the name, and in each Remove's name", () => {
    const place = placeOf();
    addQuote(place, passage("def sizes(root)", "lines 6–8"));
    addQuote(place, passage("print(free)", "line 15"));
    addQuote(place, { ...passage("Photos: 212 GB", null), title: "notes.md" });
    const html = chips(place);
    expect(html).toContain('aria-label="Remove the quote of lines 6–8 from disk-report.md"');
    expect(html).toContain('aria-label="Remove the quote of line 15 from disk-report.md"');
    // The item quoted twice is marked so its places stand out; the one quoted once is not.
    expect(html.match(/data-repeated="true"/g)).toHaveLength(2);
    expect(html).toMatch(/<li class="chip quote-chip" data-testid="quote-chip"><b>notes.md<\/b>/);
  });

  it("holds at most MAX_QUOTES for one message, and says so at the bound", () => {
    const place = placeOf();
    for (let at = 0; at < MAX_QUOTES; at += 1)
      expect(addQuote(place, passage(`p${at}`))).toBe("added");
    expect(addQuote(place, passage("one more"))).toBe("full");
    expect(quotesAt(place)).toHaveLength(MAX_QUOTES);
    expect(ASK_WORDS.full).toBe(
      "One message can quote 5 passages. Send it, or remove one, to quote more.",
    );
  });

  it("sends the passages in the established form, after a command's chip and before the words", () => {
    const place = placeOf();
    addQuote(place, passage("Photos: 212 GB", "line 3"));
    addQuote(place, { ...passage("total += size", "line 7"), title: "disk_sizes.py" });
    const quoted = takeQuotes(place)!.quotes;
    expect(composedText([], quoted, " Why so large? ")).toBe(
      [
        '> Quoting "disk-report.md", line 3:',
        "> Photos: 212 GB",
        "",
        '> Quoting "disk_sizes.py", line 7:',
        "> total += size",
        "",
        "Why so large?",
      ].join("\n"),
    );
    // Sending takes them: none are left to go with the next message.
    expect(quotesAt(place)).toEqual([]);
    expect(composedText([], [], "Just words")).toBe("Just words");
  });

  it("puts a skill's command first, on its own line, so the message is still that command and its quotes read back", () => {
    const skill = { kind: "skill", name: "summarize", insert: "/skill summarize" } as MenuRow;
    const quote = passage("Photos: 212 GB", "line 3");
    const sent = composedText([skill], [quote], "Shorter, please");
    expect(sent).toBe(
      '/skill summarize\n\n> Quoting "disk-report.md", line 3:\n> Photos: 212 GB\n\nShorter, please',
    );
    // Read back: the quote is a quote, and the command goes with the words.
    expect(splitQuotes(sent)).toEqual({
      command: "/skill summarize",
      quotes: [quote],
      words: "Shorter, please",
    });
    const html = renderToStaticMarkup(
      createElement(QuotedText, {
        text: sent,
        words: (rest: string) => createElement("div", { className: "bubble" }, rest),
      }),
    );
    expect(html).toContain('data-testid="sent-quote"');
    expect(html).toContain('<div class="bubble">/skill summarize Shorter, please</div>');
    // With no quote, a chip and the words stay on one line, as ever.
    expect(composedText([skill], [], "Shorter")).toBe("/skill summarize Shorter");
  });

  it("#8470: quoted code keeps its indent after a command and on recall, while a chip shares the first line", () => {
    const quote = passage("Example");
    const skill = { kind: "skill", name: "check", insert: "/skill check" } as MenuRow;
    const code = "\tif ready:\n\t\trun()";
    const sent = composedText([], [quote], `  /skill check\n \n${code}\n`);
    expect(splitQuotes(sent).words).toBe(code);
    expect(recalled(sent).words).toBe(`/skill check\n${code}`);
    expect(composedText([skill], [], code)).toBe("/skill check if ready:\n\t\trun()");
    expect(composedText([], [], "  /status\n  now")).toBe("/status\n  now");
    expect(composedText([], [], " \n  one line \n ")).toBe("one line");
    expect(composedText([], [], "\n    // when ready\n    run()")).toBe(
      "    // when ready\n    run()",
    );
  });

  it("refuses quotes behind one of the gateway's own commands, which reads only its first line", () => {
    const command = { kind: "command", name: "status", insert: "/status" } as MenuRow;
    const skill = { kind: "skill", name: "summarize", insert: "/skill summarize" } as MenuRow;
    const quote = passage("Photos: 212 GB");
    expect(quotesRefusal([command], [quote])).toBe(
      "This command doesn't take quotes. Remove the command or the quotes to send it.",
    );
    expect(quotesRefusal([command], [])).toBeNull();
    expect(quotesRefusal([skill], [quote])).toBeNull();
  });

  it("treats a command typed by hand as one chosen from the menu: first on its own line, and refused when it reads only its first line (#1513)", () => {
    const quote = passage("Photos: 212 GB", "line 3");
    // Typed with its words on the same line and more lines after.
    expect(composedText([], [quote], "/skill summarize Shorter\nand clearer")).toBe(
      '/skill summarize Shorter\n\n> Quoting "disk-report.md", line 3:\n> Photos: 212 GB\n\nand clearer',
    );
    expect(splitQuotes(composedText([], [quote], "/weather"))).toEqual({
      command: "/weather",
      quotes: [quote],
      words: "",
    });
    // The menu's rows tell a typed command's kind.
    const rows = [
      { kind: "command", name: "status", insert: "/status", aliases: ["/s"], description: null },
      { kind: "skill", name: "weather", insert: "/weather", description: null },
    ] as MenuRow[];
    const refused =
      "This command doesn't take quotes. Remove the command or the quotes to send it.";
    expect(quotesRefusal([], [quote], "/status", rows)).toBe(refused);
    expect(quotesRefusal([], [quote], "/s now please", rows)).toBe(refused);
    expect(quotesRefusal([], [quote], "  /status now please", rows)).toBe(refused);
    expect(quotesRefusal([], [quote], "/weather Lisbon", rows)).toBeNull();
    expect(quotesRefusal([], [quote], "/skill summarize", null)).toBeNull();
    // Not yet known: the composer reads the menu before it sends.
    expect(leadingCommand([], "/status", null)?.kind).toBe("unknown");
    // Words that only mention a command are words.
    expect(leadingCommand([], "What does /status say?", rows)).toBeNull();
    expect(quotesRefusal([], [quote], "What does /status say?", rows)).toBeNull();
  });

  it("brings a recalled or taken-back message's quotes back as chips, so a new task still refuses them (#1513)", () => {
    const place = placeOf();
    const quote = passage("Photos: 212 GB", "line 3");
    const skill = { kind: "skill", name: "summarize", insert: "/skill summarize" } as MenuRow;
    const sent = composedText([skill], [quote], "Shorter, please");
    const back = recalled(sent);
    expect(back).toEqual({ words: "/skill summarize\nShorter, please", quotes: [quote] });
    addQuote(place, passage("added since"));
    bringBack(place, back.quotes);
    expect(texts(place)).toEqual(["Photos: 212 GB", "added since"]);
    // Sent again from the field, it is the same message.
    expect(composedText([], quotesAt(place).slice(0, 1), back.words)).toBe(sent);
    // A message without quotes comes back as it was.
    expect(recalled("> just a line\n\nWhy?")).toEqual({
      words: "> just a line\n\nWhy?",
      quotes: [],
    });
  });

  it("lets a task's quotes go with it: deleted here, or replaced by another session with its key (#1513)", () => {
    // Deleted here: gone at once, and a task made later with the key starts with none.
    const place = placeOf();
    addQuote(place, passage("one"));
    dropQuotes(place.gatewayId, place.taskKey);
    expect(quotesAt(place)).toEqual([]);
    // Deleted elsewhere: the task with the same key is another session, and inherits nothing.
    const first = { ...placeOf(), sessionId: "session-a" };
    addQuote(first, passage("from the first"));
    expect(texts({ ...first, sessionId: "session-b" })).toEqual([]);
    expect(addQuote({ ...first, sessionId: "session-b" }, passage("new"))).toBe("added");
    expect(texts({ ...first, sessionId: "session-b" })).toEqual(["new"]);
    // Made before the history named its session, the same task keeps them once it does.
    const early = placeOf();
    addQuote(early, passage("early"));
    expect(texts({ ...early, sessionId: "session-c" })).toEqual(["early"]);
  });

  it("holds Send when a quote takes a message past the text's own bounds (#1513)", () => {
    const quote = passage("Photos: 212 GB");
    const tooLong = "This message is too long to send. Shorten it or remove a quote.";
    // Words that fit alone, and don't with the quote.
    const words = "a".repeat(MAX_MESSAGE_CHARS - 20);
    expect(quotesRefusal([], [], words)).toBeNull();
    expect(quotesRefusal([], [quote], words)).toBe(tooLong);
    // Within the characters, past them once written as JSON: every quotation mark counts twice.
    const marks = '"'.repeat(17_000);
    expect(marks.length).toBeLessThan(MAX_MESSAGE_CHARS);
    expect(quotesRefusal([], [quote], marks)).toBe(tooLong);
    expect(quotesRefusal([], [quote], "Why so large?")).toBeNull();
  });

  it("brings a failed send's quotes back only where its task still stands (#1564)", () => {
    // Deleted while its send was out: the send fails, and its quotes go nowhere.
    const deleted = { ...placeOf(), sessionId: "session-a" };
    addQuote(deleted, passage("from the deleted task"));
    const lost = takeQuotes(deleted)!;
    dropQuotes(deleted.gatewayId, deleted.taskKey);
    // A task made again with the key, its session not named yet.
    const fresh = { gatewayId: deleted.gatewayId, taskKey: deleted.taskKey };
    addQuote(fresh, passage("in the new task"));
    lost.settle(false);
    expect(texts(fresh)).toEqual(["in the new task"]);
    // Replaced elsewhere while its send was out: the new session's draft is not written over.
    const replaced = { ...placeOf(), sessionId: "session-a" };
    addQuote(replaced, passage("old"));
    const out = takeQuotes(replaced)!;
    const next = { ...replaced, sessionId: "session-b" };
    addQuote(next, passage("new"));
    out.settle(false);
    expect(texts(next)).toEqual(["new"]);
    // Still standing: they come back ahead of any added since, and nothing is written over.
    const standing = { ...placeOf(), sessionId: "session-a" };
    addQuote(standing, passage("sent"));
    const sent = takeQuotes(standing)!;
    addQuote(standing, passage("added since"));
    sent.settle(false);
    expect(texts(standing)).toEqual(["sent", "added since"]);
    // Sent before its session was named, which was confirmed while the send was out: one quoted
    // since is kept, and the send's come back beside it.
    const early = placeOf();
    addQuote(early, passage("before"));
    const before = takeQuotes(early)!;
    const confirmed = { ...early, sessionId: "session-a" };
    addQuote(confirmed, passage("after"));
    before.settle(false);
    expect(texts(confirmed)).toEqual(["before", "after"]);
  });

  it("shows and sends a draft bound to a session only under that session, not while another's history loads (#1564)", () => {
    const place = { ...placeOf(), sessionId: "session-a" };
    addQuote(place, passage("A's"));
    // The task reopened, its history (and so its session) not read yet: nothing shown or sent.
    const loading = { gatewayId: place.gatewayId, taskKey: place.taskKey };
    expect(texts(loading)).toEqual([]);
    expect(takeQuotes(loading)!.quotes).toEqual([]);
    // Nor added then, which would write over the draft kept unseen.
    expect(addQuote(loading, passage("too early"))).toBe("nowhere");
    // Another session with the key: still nothing.
    expect(texts({ ...loading, sessionId: "session-b" })).toEqual([]);
    // Its own session confirmed again: the draft is back, whole.
    expect(texts(place)).toEqual(["A's"]);
  });

  it("binds passages kept before the session was confirmed to the session the gateway confirms (#1564)", () => {
    // Quoted before the task's history named its session.
    const place = placeOf();
    addQuote(place, passage("early"));
    // The history names it: the passages are that session's.
    bindQuotes({ ...place, sessionId: "session-a" });
    expect(texts({ ...place, sessionId: "session-a" })).toEqual(["early"]);
    // Another session with the same key, made later elsewhere, neither shows nor sends them.
    expect(texts({ ...place, sessionId: "session-b" })).toEqual([]);
    expect(takeQuotes({ ...place, sessionId: "session-b" })!.quotes).toEqual([]);
    expect(texts({ ...place, sessionId: "session-a" })).toEqual(["early"]);
    // Sending binds them first: taken by the confirmed session, they were never another's.
    const other = placeOf();
    addQuote(other, passage("sent"));
    const sending = takeQuotes({ ...other, sessionId: "session-c" })!;
    expect(sending.quotes).toHaveLength(1);
    sending.settle(true);
  });

  it("keeps a draft made before its session was confirmed from a replacement with the same key, while its history loads and after (#1574)", () => {
    // Quoted before A's history arrived: the session isn't known yet.
    const unknown = { gatewayId: `gateway-${++gateways}`, taskKey: "agent:otto:disk" };
    addQuote(unknown, passage("A's draft"));
    // A's history arrives: the message field binds the draft to A (`bindQuotes`, as its effect does).
    const a = { ...unknown, sessionId: "session-a" };
    bindQuotes(a);
    expect(texts(a)).toEqual(["A's draft"]);
    // Replaced elsewhere by B under the same key, reopened while B's history is on its way.
    expect(texts(unknown)).toEqual([]);
    expect(takeQuotes(unknown)!.quotes).toEqual([]);
    // B's history arrives: still neither shown nor sent.
    const b = { ...unknown, sessionId: "session-b" };
    bindQuotes(b);
    expect(texts(b)).toEqual([]);
    expect(takeQuotes(b)!.quotes).toEqual([]);
    // A, opened again, has it back.
    expect(texts(a)).toEqual(["A's draft"]);
  });

  it("keeps passages with the task and the gateway they were made in", () => {
    const place = placeOf("agent:otto:disk");
    addQuote(place, passage("Photos: 212 GB"));
    expect(quotesAt({ ...place, taskKey: "agent:otto:other" })).toEqual([]);
    expect(quotesAt({ ...place, gatewayId: "another-gateway" })).toEqual([]);
    // Back on the task, they are where they were.
    expect(texts(place)).toEqual(["Photos: 212 GB"]);
    // Taking another task's passages to send leaves this one's.
    expect(takeQuotes({ ...place, taskKey: "agent:otto:other" })!.quotes).toEqual([]);
    expect(texts(place)).toEqual(["Photos: 212 GB"]);
    // A gateway that hasn't named itself keeps none and sends none.
    expect(addQuote({ gatewayId: null, taskKey: place.taskKey }, passage("x"))).toBe("nowhere");
    expect(quotesAt({ gatewayId: null, taskKey: place.taskKey })).toEqual([]);
  });

  it("keeps them through a reconnect to the same gateway, and brings back a send that didn't go", () => {
    const place = placeOf();
    addQuote(place, passage("one"));
    addQuote(place, passage("two"));
    // While reconnecting the gateway is not yet named: nothing is shown or sent.
    expect(quotesAt({ gatewayId: null, taskKey: place.taskKey })).toEqual([]);
    // The same gateway again: the same passages.
    expect(texts({ gatewayId: place.gatewayId, taskKey: place.taskKey })).toEqual(["one", "two"]);
    // A send that didn't go puts its passages back in front of one added since.
    const sent = takeQuotes(place)!;
    addQuote(place, passage("three"));
    sent.settle(false);
    expect(texts(place)).toEqual(["one", "two", "three"]);
  });

  it("keeps every quote when a full send fails while more were added, and says how many to remove", () => {
    const place = placeOf();
    for (let at = 0; at < MAX_QUOTES; at += 1) addQuote(place, passage(`sent ${at}`));
    const sent = takeQuotes(place)!;
    for (let at = 0; at < 3; at += 1) addQuote(place, passage(`new ${at}`));
    sent.settle(false);
    expect(texts(place)).toEqual([
      ...sent.quotes.map((quote) => quote.text),
      "new 0",
      "new 1",
      "new 2",
    ]);
    // Nothing more can be added, and the message can't go until three are removed.
    expect(addQuote(place, passage("one more"))).toBe("full");
    const refusal = quotesRefusal([], quotesAt(place));
    expect(refusal).toBe("One message can quote 5 passages. Remove 3 to send it.");
    expect(
      renderToStaticMarkup(
        createElement(QuoteChips, { quotes: quotesAt(place), refusal, onRemove: () => {} }),
      ),
    ).toContain(
      `<p class="quote-note" data-tone="danger" data-testid="quote-refusal">${refusal}</p>`,
    );
    expect(quotesRefusal([], sent.quotes)).toBeNull();
  });

  it("sends one message's quotes at a time, so failed sends across a task switch drop nothing (#1513)", () => {
    const place = placeOf();
    const added: string[] = [];
    const add = (text: string) => {
      if (addQuote(place, passage(text)) === "added") added.push(text);
    };
    for (let at = 0; at < MAX_QUOTES; at += 1) add(`first ${at}`);
    const first = takeQuotes(place)!;
    // Away and back, the composer is new; five more, and Send again while the first is out.
    for (let at = 0; at < MAX_QUOTES; at += 1) add(`second ${at}`);
    const second = takeQuotes(place);
    for (let at = 0; at < 3; at += 1) add(`third ${at}`);
    // Both sends fail.
    first.settle(false);
    second?.settle(false);
    // Every passage that was taken in is still there.
    expect([...texts(place)].sort()).toEqual([...added].sort());
    // The second was held back while the first was out, and goes once it has settled.
    expect(second).toBeNull();
    expect(takeQuotes(place)!.quotes).toHaveLength(2 * MAX_QUOTES);
  });

  it("#4719: a send behind one on its way takes its own passages; both failing, every one comes back, the earlier send's in front", () => {
    const place = placeOf();
    for (let at = 0; at < MAX_QUOTES; at += 1) addQuote(place, passage(`first ${at}`));
    const first = takeQuotes(place)!;
    for (let at = 0; at < MAX_QUOTES; at += 1) addQuote(place, passage(`second ${at}`));
    expect(takeQuotes(place)).toBeNull();
    const second = takeQuotes(place, true)!;
    for (let at = 0; at < MAX_QUOTES; at += 1) addQuote(place, passage(`third ${at}`));
    // The one behind comes back first, so the earlier one's land in front.
    second.settle(false);
    first.settle(false);
    expect(texts(place)).toEqual(
      ["first", "second", "third"].flatMap((which) =>
        Array.from({ length: MAX_QUOTES }, (_, at) => `${which} ${at}`),
      ),
    );
    expect(takeQuotes(place)!.quotes).toHaveLength(3 * MAX_QUOTES);
  });

  it("is held by the send that took the quotes alone: a message without quotes neither takes nor ends it (#1564)", () => {
    const place = placeOf();
    const added: string[] = [];
    const add = (text: string) => {
      if (addQuote(place, passage(text)) === "added") added.push(text);
    };
    for (let at = 0; at < MAX_QUOTES; at += 1) add(`first ${at}`);
    const first = takeQuotes(place)!;
    // A plain message goes and settles while the quoted one is still out.
    const plain = takeQuotes(place)!;
    expect(plain.quotes).toEqual([]);
    plain.settle(true);
    // The quoted send still holds the place: five more wait, and Send waits for the first.
    for (let at = 0; at < MAX_QUOTES; at += 1) add(`second ${at}`);
    expect(takeQuotes(place)).toBeNull();
    add("third");
    // The first fails: every passage taken in is there.
    first.settle(false);
    expect([...texts(place)].sort()).toEqual([...added].sort());
    // Settled once: a second settle neither puts them back again nor ends a later hold.
    const later = takeQuotes(place)!;
    first.settle(false);
    expect(texts(place)).toEqual([]);
    addQuote(place, passage("after"));
    expect(takeQuotes(place)).toBeNull();
    later.settle(true);
    expect(texts(place)).toEqual(["after"]);
  });

  it("tells the composer and the pane where a passage was added, and forgets the places left longest past the bound", () => {
    const told: Array<QuotePlace | null> = [];
    const stop = onQuotes((added) => told.push(added));
    const first = placeOf();
    addQuote(first, passage("one"));
    removeQuote(first, quotesAt(first)[0]!.id);
    stop();
    addQuote(first, passage("unheard"));
    expect(told).toEqual([first, null]);
    for (let at = 0; at < MAX_QUOTED_DRAFTS; at += 1) addQuote(placeOf(), passage(`p${at}`));
    expect(quotesAt(first)).toEqual([]);
  });

  it("shows a sent message's passages as quiet blocks of text above its words", () => {
    const words = (rest: string) => createElement("div", { className: "bubble" }, rest);
    const html = renderToStaticMarkup(
      createElement(QuotedText, {
        text: [
          '> Quoting "disk-report.md", lines 3–4, cut to its first 1,000 characters:',
          "> <b>Photos</b>: 212 GB",
          "> Backups: 96 GB",
          "",
          "Why so large?",
        ].join("\n"),
        words,
      }),
    );
    expect(html).toBe(
      '<div class="sent-quotes"><blockquote class="sent-quote" data-testid="sent-quote">' +
        '<p class="sent-quote-from">disk-report.md · lines 3–4 · cut to its first 1,000 characters</p>' +
        '<p class="sent-quote-text" dir="auto" data-code="true">&lt;b&gt;Photos&lt;/b&gt;: 212 GB\nBackups: 96 GB</p>' +
        '</blockquote></div><div class="bubble">Why so large?</div>',
    );
    // A message of passages alone has no bubble; one with none is its words as ever.
    expect(
      renderToStaticMarkup(
        createElement(QuotedText, { text: '> Quoting "notes.txt":\n> one', words }),
      ),
    ).not.toContain("bubble");
    expect(renderToStaticMarkup(createElement(QuotedText, { text: "> just a quote", words }))).toBe(
      '<div class="bubble">&gt; just a quote</div>',
    );
  });

  it("draws a passage from the code view as code, one from rendered Markdown as words, and a message's passages as one group", () => {
    const words = (rest: string) => createElement("div", { className: "bubble" }, rest);
    const html = renderToStaticMarkup(
      createElement(QuotedText, {
        text: composedText(
          [],
          [
            passage("The volume is 82% full.", null),
            { ...passage("def sizes(root):\n    out = []", "lines 6–7"), title: "disk_sizes.py" },
            { ...passage("print(total)", "line 15"), title: "disk_sizes.py" },
          ],
          "Which frees the most?",
        ),
        words,
      }),
    );
    // One group: every passage starts at its left edge.
    expect(html.match(/<div class="sent-quotes">/g)).toHaveLength(1);
    expect(html.indexOf('<div class="sent-quotes">')).toBe(0);
    const texts = [
      ...html.matchAll(/<p class="sent-quote-text" dir="auto"( data-code="true")?>([^<]*)<\/p>/g),
    ];
    expect(texts.map(([, code, text]) => [code !== undefined, text])).toEqual([
      [false, "The volume is 82% full."],
      [true, "def sizes(root):\n    out = []"],
      [true, "print(total)"],
    ]);
  });
});
