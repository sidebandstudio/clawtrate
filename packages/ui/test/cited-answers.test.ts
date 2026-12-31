// The offers of a conversation's answers, kept from one drawing to the next (#4223): only an answer
// that something changed for is looked at again. The conversation is made up.

import { MAX_HISTORY_FILES, quoteTitle, type TranscriptItem } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { citedAnswers } from "../src/work/cited-answers.ts";
import { citedPlace, loadedFiles, pressChoice } from "../src/work/cited-place.ts";

const message = (
  id: string,
  role: "user" | "assistant",
  text: string,
  more: Partial<TranscriptItem> = {},
): TranscriptItem => ({
  id,
  role,
  timestamp: 1,
  blocks: [{ kind: "text", text }],
  model: null,
  ...more,
});
const hands = (id: string, name: string) =>
  message(id, "assistant", "Here.", {
    files: [{ artifactId: `f-${id}`, name, mimeType: null, sizeBytes: 40, messageId: id }],
  });
const QUESTION = `> Quoting "${quoteTitle("report.csv")}", row 2:\n> Pears\n\nWhich row?`;
/** `count` questions about report.csv, each answered with a row of its own. */
const answered = (count: number) => {
  const items = [hands("h", "report.csv")];
  const runs = [];
  for (let n = 1; n <= count; n += 1) {
    items.push(message(`q${n}`, "user", QUESTION));
    items.push(message(`a${n}`, "assistant", `See row ${n}.`, { runId: `r${n}` }));
    runs.push({ id: `r${n}`, anchorItemId: `q${n}` });
  }
  return { items, runs };
};

/** Draws conversations as the window does, and says which answers each drawing looked at. */
function drawing() {
  let looked: string[] = [];
  const offers = citedAnswers((reply, ...rest) => {
    looked.push(reply);
    return citedPlace(reply, ...rest);
  });
  return (items: TranscriptItem[], runs: ReturnType<typeof answered>["runs"], whole = true) => {
    looked = [];
    const cite = offers(items, runs, whole);
    const cited = items.flatMap((item) => (item.runId ? [cite(item, item.runId)] : []));
    return { looked, cited };
  };
}

describe("a conversation drawn again", () => {
  it("#8423: a citation opens your document alone and asks which copy when the bot sent one too", () => {
    const { items, runs } = answered(1);
    const draw = drawing();
    const sent = (fileId: string) =>
      message("mine", "user", "Here.", {
        attachments: [{ fileId, fileName: "report.csv", mimeType: "text/plain", sizeBytes: 40 }],
      });
    const mine = items.with(0, sent("one"));
    expect(draw(mine, runs).cited[0]).toMatchObject({
      kind: "open",
      check: false,
      handed: { file: { artifactId: "one" }, sentAt: 1, sender: null },
    });
    expect(draw(items.with(0, sent("two")), runs).cited[0]).toMatchObject({
      handed: { file: { artifactId: "two" } },
    });
    expect(draw(mine.toSpliced(2, 0, sent("later")), runs).cited[0]).toBeNull();
    const both = draw([items[0]!, ...mine], runs).cited[0]!;
    expect(loadedFiles(both).map(({ file }) => file.artifactId)).toEqual(["one", "f-h"]);
    const partial = draw(mine, runs, false).cited[0]!;
    if (partial.kind !== "open" || !partial.check) throw new Error("Expected a file lookup");
    expect(
      pressChoice(partial, {
        files: [
          { artifactId: "f-h", name: "report.csv", mimeType: null, sizeBytes: 40, seq: 1, at: 0 },
        ],
        total: 1,
      }),
    ).toMatchObject({
      many: [{ file: { artifactId: "one" } }, { file: { artifactId: "f-h" } }],
    });
  });

  it("#4223: looks only at the new answer, not again at every finished one", () => {
    const draw = drawing();
    const { items, runs } = answered(200);
    const first = draw(items, runs);
    expect(first.looked).toHaveLength(200);
    expect(first.cited[2]).toMatchObject({ kind: "open", at: { row: 3 } });
    // Drawn again as a new answer is written: nothing is looked at again.
    expect(draw(items, runs)).toEqual({ looked: [], cited: first.cited });
    // With a new message every message may be a new copy: only the new answer is looked at.
    const more = structuredClone(answered(201));
    const next = draw(more.items, more.runs);
    expect(next.looked).toEqual(["See row 201."]);
    expect(next.cited.slice(0, 200)).toEqual(first.cited);
    expect(next.cited[200]).toMatchObject({ kind: "open", at: { row: 201 } });
  });

  it("#4223: looks again at an answer once something it depends on changes", () => {
    const { items, runs } = answered(3);
    const drawn = () => {
      const draw = drawing();
      draw(items, runs);
      return draw;
    };
    // Its own words.
    const reworded = items.with(4, message("a2", "assistant", "See row 9.", { runId: "r2" }));
    expect(drawn()(reworded, runs)).toMatchObject({
      looked: ["See row 9."],
      cited: [{}, { at: { row: 9 } }, {}],
    });
    // A message sent into its run on the way.
    const steer = message("s", "user", "And quick.", { steered: true, intoRun: "r2" });
    expect(drawn()(items.toSpliced(4, 0, steer), runs).looked).toEqual(["See row 2."]);
    // A file handed over before it: every answer after it, none before.
    const later = drawn()(items.toSpliced(3, 0, hands("i", "report.csv")), runs);
    expect(later.looked).toEqual(["See row 2.", "See row 3."]);
    expect(later.cited.map((cited) => loadedFiles(cited!).length)).toEqual([1, 2, 2]);
    // Another file in the place of the one before.
    const other = drawn()(items.with(0, hands("h", "other.csv")), runs);
    expect(other.looked).toHaveLength(3);
    expect(other.cited[0]).toEqual({ kind: "not-here", name: "report.csv" });
    // Its older part loaded, or not.
    const older = drawn()(items, runs, false);
    expect(older.looked).toHaveLength(3);
    expect(older.cited[0]).toMatchObject({ check: true, before: "q1" });
  });

  it("#5262: with as many files as a conversation holds, an older one is looked for, never said to be gone", () => {
    const { items, runs } = answered(1);
    const others = Array.from({ length: MAX_HISTORY_FILES }, (_, n) => hands(`o${n}`, `${n}.png`));
    // The oldest file was left out as the conversation was cut to its newest.
    const cut = [...others, ...items.slice(1)];
    expect(drawing()(cut, runs).cited).toMatchObject([
      { kind: "open", name: "report.csv", handed: null, check: true, before: "q1" },
    ]);
    // With one fewer nothing was left out: it is gone.
    expect(drawing()(cut.slice(1), runs).cited).toEqual([{ kind: "not-here", name: "report.csv" }]);
  });
});
