import { describe, expect, it } from "vitest";
import { finishedUpTo, NAMED_WORDS, pieceOf, type Named } from "../src/call-words.ts";

/** Every place the reading could stop at while `text` is written one character at a time. */
function ends(text: string) {
  const places = new Set<number>();
  for (let upTo = 0; upTo <= text.length; upTo++) places.add(finishedUpTo(text.slice(0, upTo)));
  return [...places].map((place) => text.slice(0, place));
}
const whole = (text: string, named?: Set<Named>) => pieceOf(text, 0, text.length, named);

describe("finishedUpTo", () => {
  it("#4658: takes whole sentences and paragraphs only, however the reply comes in", () => {
    expect(ends("All set. Two are open! Which one? None")).toEqual([
      "",
      "All set.",
      "All set. Two are open!",
      "All set. Two are open! Which one?",
    ]);
    expect(ends('He said "Stop." Then he left… **Done.** Next')).toEqual([
      "",
      'He said "Stop."',
      'He said "Stop." Then he left…',
      'He said "Stop." Then he left… **Done.**',
    ]);
    expect(ends("A heading\n\nMore of it")).toEqual(["", "A heading"]);
    expect(ends("完成了。還有兩個")).toEqual(["", "完成了。"]);
  });

  it.each([
    "Take fruit, e.g. Apples or pears",
    "It is 3.5 times as big",
    "It comes on the 3. May I ask",
    "See No. 5 and Fig. 2 for it",
    "Ask Dr. Osei about it",
    "J. Osei wrote it",
    "In the U.S. Congress",
    "Open report.final.pdf now",
    "Wait... what is it",
    "Run `a. B` for it",
    "One line\nand the next",
  ])("#4658: finds no end inside %j", (text) => {
    expect(ends(text)).toEqual([""]);
  });

  it.each([
    ["code", "\n\n```ts\nlet a = 1. \n```\n"],
    ["a list", "\n\n- One. Two\n- Three. Four\n"],
    ["a numbered list", "\n1. One. Two\n2. Three. Four\n"],
    ["a table", "\n\n| One. Two | Three |\n| - | - |\n"],
    ["a table with no bar in front", "\n\nName | Size. All\n--- | ---\n"],
    ["a table whose first cell holds a full stop", "\n\nName. All | Size\n--- | ---\n"],
    ["a list in a quote", "\n\n> - One. Two\n> - Three. Four\n"],
    ["a numbered list in a quote", "\n\n> 1. One. Two\n"],
    ["code in a quote", "\n\n> ```\n> a = 1. Two\n> ```\n"],
    ["code marked by spaces", "\n\n    a = 1. Two\n\n"],
    ["code marked by a tab", "\n\n\ta = 1. Two\n\n"],
    ["a link", " [The. Report](https://example.com/a.b) is in. "],
    ["an address", " It is at https://example.com/a.b now. "],
    ["an address with no scheme", " It is at www.example.com now. "],
    ["open code in a sentence", " Run `one. Two "],
  ])("#4658: goes no further than the words before %s", (_, held) => {
    const text = `Here it is.${held}More. And more. `;
    expect(ends(text)).toEqual(["", "Here it is."]);
    expect(finishedUpTo(text, true)).toBe("Here it is.".length);
  });

  it("#4658: a line under the first is read early once it is too long to begin a table, or whole", () => {
    const line = "The first is old. The second one is new, and it came in from the other list";
    expect(ends(`Two are open.\n\n${line}`)).toEqual([
      "",
      "Two are open.",
      "Two are open.\n\nThe first is old.",
    ]);
    expect(finishedUpTo("Look.\n\nOne is old. Two")).toBe(5);
    expect(finishedUpTo("Look.\n\nOne is old. Two\n")).toBe("Look.\n\nOne is old.".length);
  });

  it("#4658: an end mark that ends a whole message counts", () => {
    expect(finishedUpTo("I'll look at the list.")).toBe(0);
    expect(finishedUpTo("I'll look at the list.", true)).toBe(22);
    expect(finishedUpTo("I'll look. At the", true)).toBe(10);
  });
});

describe("pieceOf", () => {
  it("#8949: a call says the words after an address and its punctuation", () => {
    const reply = "看 https://a.example/x，然后重启。";
    expect(pieceOf(reply, 0, reply.length).text).toContain("，然后重启。");
  });

  it("#4658: a call names code, a table, a list and a link, each once, and reads the words around them", () => {
    const text = [
      "Here they are:",
      "",
      "- One",
      "- Two",
      "",
      "Run this:",
      "",
      "```sh",
      "ls",
      "```",
      "",
      "| A | B |",
      "| - | - |",
      "| 1 | 2 |",
      "",
      "- Three",
      "",
      "[The report](https://example.com/a_(b)) is in. So is https://example.com/c. Shall I send it?",
    ].join("\n");
    const piece = whole(text);
    expect(piece.names).toEqual(["list", "code", "table", "link"]);
    expect(piece.text.replace(/\s+/g, " ")).toBe(
      `Here they are: ${NAMED_WORDS.list} Run this: ${NAMED_WORDS.code} ${NAMED_WORDS.table} ` +
        `The report is in. ${NAMED_WORDS.link} So is the link. Shall I send it?`,
    );
    // Named in an earlier piece of the same reply: not again.
    expect(whole("- One\n- Two\n", new Set<Named>(["list"])).text.trim()).toBe("");
  });

  it.each([
    [
      "Ask [Ana](https://a.example) or [Dr. Osei](https://b.example/long/path) about it. Then go.",
      "Ask Ana or Dr. Osei about it. LINK Then go.",
    ],
    [
      "Compare [Q3 vs. Q4](https://a.example) with [Q1 vs. Q2](https://b.example/x) now. Then go.",
      "Compare Q3 vs. Q4 with Q1 vs. Q2 now. LINK Then go.",
    ],
    [
      "See [the plan](https://a.example/x), e.g. this one. Then go.",
      "See the plan, e.g. this one. LINK Then go.",
    ],
    [
      "See [one](https://a.example), ![a chart. Big one](https://i.example/c.png), [two. Or so](https://b.example) and [three](https://c.example). [Four](https://d.example) too.",
      "See one, a chart. Big one, two. Or so and three. LINK Four too.",
    ],
    [
      "Ask [Ana](https://a.example) or [see here.](https://b.example) Then go.",
      "Ask Ana or see here. LINK Then go.",
    ],
    [
      "It is in [the plan](https://a.example):\n- One\n- Two\n\nThen go.",
      "It is in the plan: LINK LIST Then go.",
    ],
    ["It is in [the plan](https://a.example)", "It is in the plan LINK"],
    [
      "[![A. B](https://i.example/b.png)](https://a.example) is up. See [the plan][1].\n\n[1]: https://b.example/x",
      "the link is up. LINK See the plan.",
    ],
  ])(
    "#4658: names the link after its whole sentence, reads each word once and no address: %j",
    (text, heard) => {
      const piece = whole(text);
      expect(piece.text.replace(/\s+/g, " ").trim()).toBe(
        heard.replace("LINK", NAMED_WORDS.link).replace("LIST", NAMED_WORDS.list),
      );
      // The places only go forward, to the end of the reply.
      const places = Array.from({ length: piece.text.length + 1 }, (_, upTo) => piece.at(upTo));
      expect(places).toEqual([...places].sort((a, b) => a - b));
      expect(places.at(-1)).toBe(text.length);
    },
  );

  it.each([
    ["list", "> - One. Two\n> - Three\n"],
    ["code", "    a = 1. Two\n"],
    ["table", "Name. All | Size\n--- | ---\nA | 1\n"],
  ] as const)("#4658: only names a %s that its first marks alone don't show", (kind, held) => {
    const piece = whole(`Look.\n\n${held}\nThen go.`);
    expect(piece.text.split(/\n+/)).toEqual(["Look.", NAMED_WORDS[kind], "Then go."]);
  });

  it("#4658: a table read into before its bar came is read no further", () => {
    const text = "Name. All | Size\n--- | ---\nA | 1\n\nThen go.";
    expect(finishedUpTo("Name. All")).toBe(5);
    expect(pieceOf(text, 5, text.length).text.split(/\n+/)).toEqual([
      NAMED_WORDS.table,
      "Then go.",
    ]);
  });

  it.each([
    ["list", "Look.\n\n- One\n- Two\n\nThen go.", "Look. Then go."],
    ["code", "Look.\n\n```\nls\n```\n\nThen go.", "Look. Then go."],
    ["table", "Look.\n\n| A | B |\n| - | - |\n\nThen go.", "Look. Then go."],
    ["link", "See [the plan](https://a.example) now. Then go.", "See the plan now. Then go."],
    ["link", "It is at https://a.example now.\n\nhttps://b.example", "It is at now."],
  ] as const)(
    "#4658: with no words of its own, a call leaves out a %s and says nothing in its place",
    (_, text, heard) => {
      const piece = pieceOf(text, 0, text.length, new Set(), { names: false });
      expect(piece.text.replace(/\s+/g, " ").trim()).toBe(heard);
      expect(piece.at(piece.text.length)).toBe(text.length);
    },
  );

  it("#4658: an address alone is only named, and an email address and inline code are read", () => {
    expect(whole("https://example.com/a").text.trim()).toBe(NAMED_WORDS.link);
    for (const text of ["Write to a@example.com today.", "Run `ls` there.", "  One  two "])
      expect(whole(text)).toMatchObject({ text, names: [] });
  });

  it("#4658: a place in what is said is the place in the reply, and never inside what is only named", () => {
    const text = "One. See [the report](https://example.com) now.\n\n- a\n- b\n\nBye now";
    const piece = pieceOf(text, 4, text.length);
    expect(piece.text.startsWith("See the report now.")).toBe(true);
    expect(piece.at(0)).toBe(4);
    const place = (words: string) => piece.at(piece.text.indexOf(words) + words.length);
    expect(place("See")).toBe(text.indexOf("See") + 3);
    expect(place("the rep")).toBe(text.indexOf("the rep") + 7);
    expect(place("report now")).toBe(text.indexOf(" now.") + 4);
    expect(place("I put the li")).toBe(text.indexOf(" now.") + 5);
    expect(place("I put the list")).toBe(text.indexOf("- a"));
    expect(place("Bye")).toBe(text.indexOf("Bye") + 3);
    expect(piece.at(piece.text.length)).toBe(text.length);
  });
});
