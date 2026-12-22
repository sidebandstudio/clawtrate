// A bot's own change to its routine, as every screen says it (`routineLineParts`), and when its
// Undo shows (`routineLineShows`): the kinds of schedule a change moved between, and an Undo that
// stays beside a refusal that says what to delete first.
import type { EngineLine } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { routineLineShows } from "../src/bots/line-words.ts";
import { routineLineWords } from "../src/engine-lines.ts";

type Line = Extract<EngineLine, { kind: "routine-changed" }>;
const NOW = Date.UTC(2026, 11, 21, 12, 0);
const HOUR = 60 * 60_000;
const line = (fields: Partial<Line> = {}): Line => ({
  kind: "routine-changed",
  checkInId: "r1",
  messageId: "m1",
  name: "Harbour tide",
  change: "schedule",
  undone: false,
  ...fields,
});

describe("a routine line's words", () => {
  it("#4168: says the kinds a change of schedule moved between, each way", () => {
    const said = (from: NonNullable<Line["kinds"]>["from"], to: typeof from) =>
      routineLineWords(line({ kinds: { from, to } }), "Tern");
    expect(said("once", "days")).toBe(
      "Tern changed when the routine “Harbour tide” runs: now on set days each week, instead of once.",
    );
    expect(said("every", "days")).toBe(
      "Tern changed when the routine “Harbour tide” runs: now on set days each week, instead of at a set interval.",
    );
    expect(said("cron", "days")).toBe(
      "Tern changed when the routine “Harbour tide” runs: now on set days each week, instead of on a custom schedule.",
    );
    expect(said("days", "once")).toBe(
      "Tern changed when the routine “Harbour tide” runs: now once, instead of on set days each week.",
    );
    expect(said("days", "every")).toBe(
      "Tern changed when the routine “Harbour tide” runs: now at a set interval, instead of on set days each week.",
    );
  });

  it("#4168: a change within one kind, and every change undone or under way, keeps today's words", () => {
    expect(routineLineWords(line(), "Tern")).toBe(
      "Tern changed when the routine “Harbour tide” runs.",
    );
    const kinds = { from: "once", to: "days" } as const;
    expect(routineLineWords(line({ kinds, undone: true }), "Tern")).toBe(
      "“Harbour tide” runs as it did before.",
    );
    expect(routineLineWords(line({ kinds }), "Tern", true)).toBe("Putting back “Harbour tide”…");
  });
});

describe("a routine line's Undo after a refusal", () => {
  const removed = line({ change: "removed", until: NOW + 30 * 60_000 });

  it("#4168: stays beside a refusal that says what to delete first, while the routine is kept", () => {
    const pressed = { refused: "Delete one of them, and Undo works again.", again: true };
    expect(routineLineShows(removed, pressed, NOW, true, true)).toEqual({
      undoing: false,
      refused: pressed.refused,
      undo: true,
    });
    // Where bots can't change, it goes as before.
    expect(routineLineShows(removed, pressed, NOW, false, true).undo).toBe(false);
  });

  it("#4168: goes with the words that say what to delete once the routine is no longer kept, also when the answer comes after that", () => {
    const pressed = { refused: "Delete one of them, and Undo works again.", again: true };
    const gone = { undoing: false, refused: null, undo: false };
    expect(routineLineShows(removed, pressed, removed.until! - 1, true, true).undo).toBe(true);
    expect(routineLineShows(removed, pressed, removed.until!, true, true)).toEqual(gone);
    // The clock moves by the minute: an answer that came after the hour says nothing at once.
    const late = { ...pressed, at: removed.until! };
    expect(routineLineShows(removed, late, removed.until! - 1000, true, true)).toEqual(gone);
    // Any other refusal's words stay past the hour, as before.
    const plain = { refused: "That routine can't be put back.", at: removed.until! };
    expect(routineLineShows(removed, plain, removed.until!, true, true)).toEqual({
      undoing: false,
      refused: plain.refused,
      undo: false,
    });
  });

  it("#4168: goes beside any other refusal", () => {
    const pressed = { refused: "That routine can't be put back." };
    expect(routineLineShows(removed, pressed, NOW, true, true)).toEqual({
      undoing: false,
      refused: pressed.refused,
      undo: false,
    });
  });
});
