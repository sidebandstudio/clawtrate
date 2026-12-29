// The words of the receipt a bot's update of a memory leaves in its conversation. Bots and memory
// are made up.

import type { MemoryChange } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { memoryWriter } from "../src/memory/memory-groups.ts";
import {
  botList,
  differsLine,
  receiptLine,
  receiptTitle,
  savedLine,
} from "../src/memory/receipt-words.ts";

const change = (fields: Partial<MemoryChange> = {}): MemoryChange => ({
  scope: "bot",
  file: "MEMORY.md",
  was: { text: "Comes Thursday.", source: { by: "person" }, updatedAt: 1 },
  text: "Comes Friday.",
  source: { by: "bot", botId: "pip", taskId: "t1", turnId: "turn-1" },
  at: 2,
  state: "done",
  current: "Comes Friday.",
  reaches: true,
  ...fields,
});

describe("a memory receipt", () => {
  it("#3736: says what the bot updated by its scope, and who gets it from when", () => {
    expect(receiptTitle({ scope: "task" }, "Pip")).toBe(
      "Pip updated its notes for this conversation.",
    );
    expect(receiptTitle({ scope: "bot" }, "Pip")).toBe("Pip updated what it remembers.");
    expect(receiptTitle({ scope: "personal" }, "Pip")).toBe("Pip updated your profile.");
    expect(receiptLine(change(), "Pip", ["Pip", "June"])).toBe(
      "Only Pip gets this, from its next run.",
    );
    expect(receiptLine(change({ scope: "task", taskId: "t1" }), "Pip", [])).toBe(
      "Only Pip gets this, in this conversation, from its next run.",
    );
    expect(receiptLine(change({ scope: "personal" }), "Pip", ["Pip", "June", "Otto"])).toBe(
      "Pip, June and Otto use your profile, and get this from their next runs.",
    );
    expect(receiptLine(change({ scope: "personal" }), "Pip", ["Pip"])).toBe(
      "Pip uses your profile, and gets this from its next run.",
    );
    expect(botList(["Pip", "June", "Otto", "Cy", "Max"])).toBe("Pip, June and 3 more");
  });

  it("#3736: never says a run gets what it won't: left out to fit, or a profile the bot no longer uses", () => {
    expect(receiptLine(change({ reaches: false }), "Pip", ["Pip"])).toBe(
      "Saved, but Pip's next run leaves it out to fit the size limit.",
    );
    expect(receiptLine(change({ scope: "personal", reaches: false }), "Pip", ["June"])).toBe(
      "Pip no longer uses your profile, so its next run won't get this.",
    );
  });

  it("#3736: says when it was undone, changed since or removed, so Undo is no longer offered", () => {
    const undone = change({ state: "undone", current: "Comes Thursday." });
    const changed = change({ state: "changed", current: "Due at six." });
    const gone = change({ state: "gone", current: null });
    // As the engine says where the change stands: the same words left by a newer edit are that edit.
    expect(receiptLine(change({ state: "changed" }), "Pip", ["Pip"])).toBe(
      "It's been changed since. It now says “Comes Friday.”.",
    );
    expect(receiptLine(undone, "Pip", ["Pip"])).toBe("Undone. It's back to what it was.");
    expect(receiptLine(changed, "Pip", ["Pip"])).toBe(
      "It's been changed since. It now says “Due at six.”.",
    );
    expect(receiptLine(gone, "Pip", ["Pip"])).toBe(
      "It's been removed since, so there's nothing to undo.",
    );
  });

  it("#7154: a correction names a person without claiming that the reader saved the old text", () => {
    const was = change().was;
    expect(savedLine(was, () => null, was.updatedAt, memoryWriter)).toBe(
      "A person saved this today.",
    );
    const source = { by: "person", name: "Sam" } as const;
    expect(savedLine({ ...was, source }, () => null, was.updatedAt, memoryWriter)).toBe(
      "Sam saved this today.",
    );
  });

  it("#3736: says who saved the old text and when, by the app's day words, and nothing for an earlier one", () => {
    const now = new Date(2026, 11, 20, 15, 0).getTime();
    const names = (botId: string) => (botId === "pip" ? "Pip" : null);
    const was = (source: MemoryChange["was"]["source"], updatedAt: number) => ({
      text: "Comes Thursday.",
      source,
      updatedAt,
    });
    const pip = { by: "bot", botId: "pip", taskId: "t1", turnId: "turn-1" } as const;
    expect(savedLine(was({ by: "person" }, new Date(2026, 11, 20, 9).getTime()), names, now)).toBe(
      "You saved this today.",
    );
    expect(savedLine(was(pip, new Date(2026, 11, 19, 23).getTime()), names, now)).toBe(
      "Pip saved this yesterday.",
    );
    expect(savedLine(was(pip, new Date(2026, 11, 18, 8).getTime()), names, now)).toMatch(
      /^Pip saved this on Dec\s18\.$/,
    );
    expect(savedLine(was({ by: "earlier" }, now), names, now)).toBeNull();
    expect(savedLine(was({ ...pip, botId: "gone" }, now), names, now)).toBeNull();
  });
  it("#3736: says in one line when only the link or formatting changed, never an address, and only while it stands", () => {
    const same = { was: { ...change().was, text: "Route" }, text: "Route", current: "Route" };
    expect(differsLine(change({ ...same, differs: "link" }))).toBe("Only its link changed.");
    expect(differsLine(change({ ...same, differs: "formatting" }))).toBe(
      "Only its formatting changed.",
    );
    expect(differsLine(change({ ...same, differs: "both" }))).toBe(
      "Only its link and formatting changed.",
    );
    // A change of words says nothing more.
    expect(differsLine(change())).toBeNull();
    // Once undone, changed since or gone, the receipt's own line says where it stands.
    for (const state of ["undone", "changed", "gone"] as const) {
      expect(differsLine(change({ ...same, differs: "link", state }))).toBeNull();
    }
  });
});
