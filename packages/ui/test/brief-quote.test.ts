// A quote of a drawn brief (#3523) is measured in its reply's stored words, the words the engine
// checks a quote against, never where the brief draws them. Each check here builds the stored
// reply with the engine's own `briefText` and asks the engine's own `messageQuotes` whether the
// quote the app would send passes, so the app's count and the engine's can never drift.
import type { RoutineBrief } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { briefText } from "../../engine/src/briefs/commands.ts";
import { messageQuotes } from "../../engine/src/turns/quotes.ts";
import type { StateView, Task } from "../../engine/src/types.ts";
import type { Brief, BriefItem } from "../../engine/src/wire/frames.ts";
import { indexBrief } from "../src/brief/quote.ts";

const HOUR = 3_600_000;
const NOON = Date.UTC(2026, 10, 16, 12);

const item = (text: string, source: BriefItem["sources"][number]): BriefItem => ({
  text,
  sources: [source],
});
const task = (taskId: string): BriefItem["sources"][number] => ({
  kind: "task",
  taskId,
  botId: "otto",
});

/** A brief with all three sections: Today's routine row comes second as stored, first as drawn. */
const BRIEF: Brief = {
  checkInId: "routine-brief",
  title: "Monday brief",
  sections: {
    needsYou: [
      item("Otto asks whether to keep two copies of last night's backup or one.", {
        kind: "request",
        turnId: "turn-ask",
        requestId: "keep",
        taskId: "agent:otto:backup",
        botId: "otto",
      }),
      item("The DNS blocklist update failed twice and still shows failed.", task("dns")),
    ],
    today: [
      item("Before the installer visits, the questions are ready.", {
        kind: "file",
        fileId: "quote-pdf",
        taskId: "heat",
        botId: "otto",
      }),
      item("Otto checks free space on the media box.", {
        kind: "routine",
        checkInId: "disk",
        botId: "otto",
        at: NOON + 8 * HOUR,
      }),
    ],
    overnight: [
      item("Otto finished the backup check: 412 GB.", {
        kind: "message",
        messageId: "m-backup",
        taskId: "agent:otto:backup",
        botId: "otto",
      }),
      item("Otto finished the backup check: 412 GB.", task("again")),
    ],
  },
  read: { since: NOON - 24 * HOUR, bots: 1, overnight: { handed: 2, total: 2 } },
};

/** The record the engine reads while it writes the brief's text and checks a quote of it. */
function record(text: string): StateView {
  const named = { name: "Name" };
  return {
    bot: () => ({ name: "Otto" }),
    task: () => ({ title: "A task" }),
    request: () => ({ prompt: "Keep two copies?" }),
    storedFile: () => named,
    checkIn: () => named,
    message: (id: string) =>
      id === "brief" ? { id, role: "bot", taskId: "agent:otto:main", text } : undefined,
  } as unknown as StateView;
}
const MAIN = { id: "agent:otto:main", botId: "otto" } as Task;

/** The same brief as the app holds it. */
function held(brief: Brief): RoutineBrief {
  const rows = (items: BriefItem[]) =>
    items.map((each) => ({ text: each.text, sources: [], answers: [] }));
  return {
    routineId: brief.checkInId ?? "",
    title: brief.title,
    needsYou: rows(brief.sections.needsYou),
    today: rows(brief.sections.today),
    overnight: rows(brief.sections.overnight),
    read: brief.read,
  };
}

/** What the engine says of a quote of the stored reply `text`: its quotes, or why it refused. */
const check = (text: string, at: number, words: string) =>
  messageQuotes(record(text), MAIN, [{ messageId: "brief", at, text: words, comment: "" }]);

describe("#3523: a quote of a drawn brief is measured in the stored reply's words", () => {
  const text = briefText(record(""), BRIEF, "America/New_York");
  const { words, places } = indexBrief(held(BRIEF), text);

  it("#3523: every row's words are at their place in the stored words, as the engine checks", () => {
    expect([...places.keys()]).toEqual([
      "title",
      "needsYou:0",
      "needsYou:1",
      "today:0",
      "today:1",
      "overnight:0",
      "overnight:1",
      "read",
    ]);
    for (const [place, at] of places) {
      if (place === "title" || place === "read") continue;
      const [section, index] = place.split(":") as [keyof Brief["sections"], string];
      const row = BRIEF.sections[section][Number(index)]!;
      expect(check(text, at, row.text)).toEqual([expect.objectContaining({ at, text: row.text })]);
      // Any part of the row, at its place.
      const part = row.text.slice(4, 20);
      expect(check(text, at + 4, part)).toEqual([expect.objectContaining({ at: at + 4 })]);
    }
  });

  it("#3523: a row's words at the place they are drawn, not stored, are refused by the engine", () => {
    // Today draws the routine's row first; where it is drawn is not where it is stored.
    const routine = places.get("today:1")!;
    const before = places.get("today:0")!;
    expect(routine).toBeGreaterThan(before);
    expect(check(text, before, "Otto checks free space")).toBe(
      "That passage doesn't match the reply.",
    );
  });

  it("#3523: two rows with the same words each have their own place, in order", () => {
    const first = places.get("overnight:0")!;
    const second = places.get("overnight:1")!;
    expect(second).toBeGreaterThan(first);
    expect(words.slice(second, second + 10)).toBe("Otto finis");
  });

  it("#3523: the stored words are the engine's count of the whole reply", () => {
    expect(check(text, 0, words.slice(0, 900))).toEqual([expect.objectContaining({ at: 0 })]);
    expect(words.startsWith("Monday brief\nNeeds you\n")).toBe(true);
  });

  it("#3523: a row whose words carry Markdown, or a reply cut before it, gives it no place", () => {
    const marked: Brief = {
      ...BRIEF,
      sections: {
        ...BRIEF.sections,
        needsYou: [item("Keep *two* copies?", task("dns")), ...BRIEF.sections.needsYou],
      },
    };
    const markedText = briefText(record(""), marked, "UTC");
    const { places: markedPlaces, words: markedWords } = indexBrief(held(marked), markedText);
    expect(markedPlaces.has("needsYou:0")).toBe(false);
    // The rows after it keep theirs.
    expect(markedPlaces.has("needsYou:1")).toBe(true);
    // The drawn words of that row are not the stored words: the engine refuses them anywhere.
    expect(markedWords).toContain("Keep two copies?");
    const { places: cut } = indexBrief(held(BRIEF), text.slice(0, text.indexOf("## Today")));
    expect([...cut.keys()]).toEqual(["title", "needsYou:0", "needsYou:1"]);
  });
});

it("#3523: a row that repeats the title or a section heading quotes the list item", () => {
  const same: Brief = {
    ...BRIEF,
    sections: {
      needsYou: [item("Monday brief", task("a")), item("Today", task("b"))],
      today: [item("Today", task("c"))],
      overnight: [item("Overnight", task("d"))],
    },
  };
  const text = briefText(record(""), same, "UTC");
  const { words, places } = indexBrief(held(same), text);
  for (const [section, rows] of Object.entries(same.sections)) {
    rows.forEach((row, index) => {
      const at = places.get(`${section as keyof Brief["sections"]}:${index}`)!;
      expect(words.slice(at, at + row.text.length + 2)).toBe(row.text + " [");
      expect(check(text, at, row.text)).toEqual([expect.objectContaining({ at })]);
    });
  }
});

it("#3523: a later row cannot borrow its offset from a previous row's formatted words", () => {
  const same: Brief = {
    ...BRIEF,
    sections: {
      needsYou: [item("Keep *both*", task("a")), item("Keep both", task("b"))],
      today: [],
      overnight: [],
    },
  };
  const text = briefText(record(""), same, "UTC");
  const { words, places } = indexBrief(held(same), text);
  expect(places.has("needsYou:0")).toBe(false);
  expect(places.get("needsYou:1")).toBe(words.indexOf("Keep both [2]"));
});
