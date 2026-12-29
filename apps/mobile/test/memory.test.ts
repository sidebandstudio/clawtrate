import type { ActionCall, MemoryEntry } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { forgetTarget, shownLineOf } from "../src/presentation/memory.ts";

const TODAY = new Date(2026, 11, 19, 9, 5).getTime();

const item = (over: Partial<MemoryEntry>): MemoryEntry => ({
  id: over.text ?? "x",
  scope: "bot",
  file: "MEMORY.md",
  text: "x",
  source: { by: "person" },
  updatedAt: TODAY,
  ...over,
});

const remember = (over: Partial<ActionCall> = {}, engine = true): ActionCall => ({
  id: "c1",
  name: "remember",
  args: { scope: "personal", text: "Accepted an internship" },
  status: "returned",
  isError: false,
  text: "Remembered in your profile: Accepted an internship",
  details: null,
  commandBearing: false,
  startedAt: 1,
  endedAt: 2,
  fromHistory: false,
  ...(engine && { engineTool: "remember", engineTitle: "Accepted an internship" }),
  ...over,
});

describe("Forget on a Remembered row", () => {
  it("finds the one item with the row's title, in the profile, the bot's memory or its own task", () => {
    expect(forgetTarget(remember(), [saved], "t1")).toBe(saved);
    expect(forgetTarget(remember(), [saved, { ...note, taskId: "t2" }], "t1")).toBe(saved);
    expect(forgetTarget(remember(), [note], "t1")).toBe(note);
    // Two items read the same: Forget could take the wrong one, so there is none.
    expect(forgetTarget(remember(), [saved, note], "t1")).toBeNull();
    expect(forgetTarget(remember(), [], "t1")).toBeNull();
  });

  const saved = item({ id: "p1", text: "Accepted an internship", scope: "personal" });
  const note = item({ id: "n1", text: "Accepted an internship", scope: "task", taskId: "t1" });

  it("matches a long item by the row's shortened title", () => {
    const long = "Accepted an internship at the botanical garden, starting in June next year";
    const call = remember({ engineTitle: `${long.slice(0, 59).trimEnd()}…` });
    expect(forgetTarget(call, [{ ...saved, text: long }], "t1")?.id).toBe("p1");
  });

  it("offers none for an item that existed already, a failed call or another tool", () => {
    expect(forgetTarget(remember({ existed: true }), [saved], "t1")).toBeNull();
    expect(forgetTarget(remember({ isError: true }), [saved], "t1")).toBeNull();
    expect(forgetTarget(remember({ status: "running" }), [saved], "t1")).toBeNull();
    expect(forgetTarget(remember({ engineTool: "forget" }), [saved], "t1")).toBeNull();
    expect(forgetTarget(remember({}, false), [saved], "t1")).toBeNull();
  });
});

it("#7457: a widget action names the confirmed widget on the phone", () => {
  const line = (engineTool: string) =>
    shownLineOf(remember({ name: engineTool, engineTool, engineTitle: "Next up" }), {}).title;
  expect(line("make_widget")).toBe("Made the widget Next up");
  expect(line("update_widget")).toBe("Updated the widget Next up");
});

describe("a memory tool's line", () => {
  it("reads Remembered with the title, and Forgot once forgotten", () => {
    const line = shownLineOf(remember(), {});
    expect([line.verb, line.object]).toEqual(["Remembered", "“Accepted an internship”"]);
    expect(line.spoken.startsWith("Remembered “Accepted an internship”, ")).toBe(true);
    expect(shownLineOf(remember(), {}, true).title).toBe("Forgot “Accepted an internship”");
    expect(shownLineOf(remember({ status: "running", endedAt: null, text: null }), {}).verb).toBe(
      "Remembering",
    );
  });

  it("reads Already remembered for an item that was there before", () => {
    expect(shownLineOf(remember({ existed: true }), {}).title).toBe(
      "Already remembered “Accepted an internship”",
    );
  });

  it("leaves another call's line as it is", () => {
    expect(shownLineOf(remember({}, false), {}).verb).toBe("Call to");
  });
});

describe("a Gmail draft's line", () => {
  const reason = "Gmail didn't say whether it saved the draft, so check Drafts in Gmail.";
  const draft = (over: Partial<ActionCall> = {}): ActionCall =>
    remember({
      name: "save_gmail_draft",
      args: { to: ["ferry@example.com"] },
      isError: true,
      text: `${reason}\nDon't save it again unless the person asks.`,
      engineTool: "save_gmail_draft",
      engineTitle: "ferry@example.com and 2 others",
      ...over,
    });

  it("#3617: a failed draft that may be there says the bot tried to save it, to whom the engine recorded", () => {
    const line = shownLineOf(draft(), {});
    expect([line.verb, line.object]).toEqual([
      "Tried to save a draft to",
      "ferry@example.com and 2 others",
    ]);
    expect(line.title).toBe(`Tried to save a draft to ferry@example.com and 2 others · ${reason}`);
    expect(shownLineOf(draft({ isError: false, text: "Saved." }), {}).title).toBe(
      "Saved a draft to ferry@example.com and 2 others",
    );
    const saving = draft({ status: "running", endedAt: null, isError: false, text: null });
    expect(shownLineOf(saving, {}).title).toBe("Saving a draft");
  });

  it("#3617: someone else's failed draft that may be there says the bot tried to save it, and never to whom", () => {
    const { engineTitle: _, ...others } = draft({ text: null });
    const line = shownLineOf({ ...others, mayBeSaved: true }, {});
    expect([line.verb, line.object, line.title]).toEqual([
      "Tried to save a draft",
      "",
      "Tried to save a draft",
    ]);
    expect(shownLineOf(others, {}).title).not.toMatch(/^Tried/);
  });

  it("#3617: someone else's saved draft says the bot saved it, and never to whom", () => {
    const { engineTitle: _, ...others } = draft({ isError: false, text: "Saved." });
    expect(shownLineOf(others, {}).title).toBe("Saved a draft");
  });

  it("#3617: a draft Gmail refused says the bot couldn't save it, with the reason", () => {
    const no = "Google refused the request on desk@example.com.";
    const { engineTitle: _, ...refused } = draft({ text: no });
    const line = shownLineOf(refused, {});
    expect([line.verb, line.object, line.title]).toEqual([
      "Couldn't save a draft",
      "",
      `Couldn't save a draft · ${no}`,
    ]);
  });
});
