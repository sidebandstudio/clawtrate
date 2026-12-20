// The words of the receipt a bot's update of a memory leaves in its conversation. Bots and memory
// are made up.

import type { MemoryChange } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { botList, receiptLine, receiptState, receiptTitle } from "../src/memory/receipt-words.ts";

const change = (fields: Partial<MemoryChange> = {}): MemoryChange => ({
  scope: "bot",
  file: "MEMORY.md",
  was: { text: "Comes Thursday.", source: { by: "person" }, updatedAt: 1 },
  text: "Comes Friday.",
  source: { by: "bot", botId: "pip", taskId: "t1", turnId: "turn-1" },
  at: 2,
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
    const undone = change({ current: "Comes Thursday." });
    const changed = change({ current: "Due at six." });
    const gone = change({ current: null });
    expect([change(), undone, changed, gone].map(receiptState)).toEqual([
      "done",
      "undone",
      "changed",
      "gone",
    ]);
    expect(receiptLine(undone, "Pip", ["Pip"])).toBe("Undone. It's back to what it was.");
    expect(receiptLine(changed, "Pip", ["Pip"])).toBe(
      "It's been changed since. It now says “Due at six.”.",
    );
    expect(receiptLine(gone, "Pip", ["Pip"])).toBe(
      "It's been removed since, so there's nothing to undo.",
    );
  });
});
