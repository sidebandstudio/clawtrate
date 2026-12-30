// Where a search result goes on iPhone (docs/design/search.md, sections 9 and 11): pushed over
// Search, which Back returns to past the bot's tasks, and which stays beside the chat on iPhone
// Duo unfolded (`src/navigation.ts`); a task two screens hold at once, the chat and Search reading
// its history, open until both let go (`src/holds.ts`); and the smallest scroll that brings an
// opened message into view under the chat's band (`revealOffset`).

import type { BridgeCommand } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { countedHolds } from "../src/holds.ts";
import { back, HOME, panesFor, type Route } from "../src/navigation.ts";
import { revealOffset } from "../src/presentation/reading-place.ts";

describe("a place opened from Search", () => {
  const fromSearch: Route = { name: "task", botId: "otto", key: "agent:otto:disk", from: "search" };
  const fromBot: Route = { name: "task", botId: "otto", key: "agent:otto:disk" };

  it("goes Back to Search, past the bot's tasks; a task opened from those goes Back to them", () => {
    expect(back(fromSearch)).toEqual(HOME);
    expect(back(fromBot)).toEqual({ name: "bot", botId: "otto" });
  });

  it("Search shows where Home would while it is in the stack, one screen at a time", () => {
    expect(panesFor(HOME, false, true)).toEqual({ list: "search", chat: null });
    expect(panesFor(HOME, false, false)).toEqual({ list: "home", chat: null });
    expect(panesFor(fromSearch, false, true)).toEqual({ list: null, chat: "task" });
  });

  it("side by side, Search stays beside the chat it opened; a bot's tasks stay beside theirs", () => {
    expect(panesFor(HOME, true, true)).toEqual({ list: "search", chat: "none" });
    expect(panesFor(fromSearch, true, true)).toEqual({ list: "search", chat: "task" });
    expect(panesFor(fromBot, true, true)).toEqual({ list: "bot", chat: "task" });
    expect(panesFor({ name: "bot", botId: "otto" }, true, true)).toEqual({
      list: "bot",
      chat: "none",
    });
  });
});

describe("a task two screens hold", () => {
  function counted() {
    const sent: BridgeCommand[] = [];
    const refuse = new Set<string>();
    const { apply, handOver } = countedHolds(async (command) => {
      sent.push(command);
      if (command.type === "openSession" && refuse.has(command.key)) throw new Error("refused");
      return undefined as never;
    });
    return { sent, refuse, apply, handOver };
  }
  const open = (key: string): BridgeCommand => ({ type: "openSession", key });
  const close = (key: string): BridgeCommand => ({ type: "closeSession", key });

  it("is opened once, by the first, and closed once, by the last to let go", async () => {
    const { sent, apply } = counted();
    await apply(open("a"));
    await apply(open("a"));
    await apply(close("a"));
    expect(sent).toEqual([open("a")]);
    await apply(close("a"));
    expect(sent).toEqual([open("a"), close("a")]);
  });

  it("a refused first open holds nothing, so the next asks again", async () => {
    const { sent, refuse, apply } = counted();
    refuse.add("a");
    await expect(apply(open("a"))).rejects.toThrow("refused");
    refuse.clear();
    await apply(open("a"));
    expect(sent).toEqual([open("a"), open("a")]);
  });

  it("#8198: every reader waiting for the same open hears its refusal", async () => {
    const { sent, apply, refuse } = counted();
    refuse.add("a");
    const answers = await Promise.allSettled([apply(open("a")), apply(open("a"))]);
    expect(answers.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect(sent).toEqual([open("a")]);
  });

  it("handed over, goes to the next screen to open it: that open sends nothing, and its close closes", async () => {
    const { sent, apply, handOver } = counted();
    await apply(open("a"));
    const takeBack = handOver("a");
    await apply(open("a"));
    expect(sent).toEqual([open("a")]);
    // Taken, the hold can't be taken back: the chat's is the only one.
    takeBack();
    await Promise.resolve();
    expect(sent).toEqual([open("a")]);
    await apply(close("a"));
    expect(sent).toEqual([open("a"), close("a")]);
  });

  it("taken back before any screen opened it, closes the task", async () => {
    const { sent, apply, handOver } = counted();
    await apply(open("a"));
    const takeBack = handOver("a");
    takeBack();
    await Promise.resolve();
    expect(sent).toEqual([open("a"), close("a")]);
    // Taken back once, it is gone: the next open opens again.
    await apply(open("a"));
    expect(sent).toEqual([open("a"), close("a"), open("a")]);
  });

  it("handed over while another screen holds it too, goes at once", async () => {
    const { sent, apply, handOver } = counted();
    await apply(open("a"));
    await apply(open("a"));
    handOver("a")();
    await apply(close("a"));
    expect(sent).toEqual([open("a"), close("a")]);
  });

  const preview = (key: string): BridgeCommand => ({ type: "openSession", key, preview: true });
  const unpreview = (key: string): BridgeCommand => ({ type: "closeSession", key, preview: true });

  it("#8255: a chat over its preview is opened as read, and stays so when the preview goes", async () => {
    const { sent, apply } = counted();
    await apply(preview("a"));
    await apply(preview("a"));
    await apply(open("a"));
    await apply(open("a"));
    expect(sent).toEqual([preview("a"), open("a")]);
    await apply(unpreview("a"));
    await apply(unpreview("a"));
    await apply(close("a"));
    expect(sent).toEqual([preview("a"), open("a")]);
    await apply(close("a"));
    expect(sent).toEqual([preview("a"), open("a"), close("a")]);
  });

  it("#8255: a chat left while a preview still holds it is only previewed again", async () => {
    const { sent, apply } = counted();
    await apply(open("a"));
    await apply(preview("a"));
    expect(sent).toEqual([open("a")]);
    await apply(close("a"));
    expect(sent).toEqual([open("a"), preview("a")]);
    await apply(open("a"));
    expect(sent).toEqual([open("a"), preview("a"), open("a")]);
    await apply(close("a"));
    await apply(unpreview("a"));
    expect(sent.slice(3)).toEqual([preview("a"), unpreview("a")]);
  });

  it("#8255: a refused open over a preview leaves the preview, and its own close takes nothing", async () => {
    const { sent, refuse, apply } = counted();
    await apply(preview("a"));
    refuse.add("a");
    await expect(apply(open("a"))).rejects.toThrow("refused");
    await apply(close("a"));
    expect(sent).toEqual([preview("a"), open("a")]);
    await apply(unpreview("a"));
    expect(sent.slice(2)).toEqual([unpreview("a")]);
  });

  it("#8255: a preview gone while the chat's open is refused leaves nothing open", async () => {
    const { sent, refuse, apply } = counted();
    await apply(preview("a"));
    refuse.add("a");
    const opening = apply(open("a"));
    await apply(unpreview("a"));
    await expect(opening).rejects.toThrow("refused");
    expect(sent).toEqual([preview("a"), open("a"), close("a")]);
  });

  it("#8255: a refused preview leaves the chat opened over it", async () => {
    const { sent, refuse, apply } = counted();
    refuse.add("a");
    const previewing = apply(preview("a"));
    refuse.clear();
    await apply(open("a"));
    await expect(previewing).rejects.toThrow("refused");
    await apply(unpreview("a"));
    expect(sent).toEqual([preview("a"), open("a")]);
    await apply(close("a"));
    expect(sent.slice(2)).toEqual([close("a")]);
  });

  it("#8255: a hold handed over isn't taken by a preview, and taken back leaves only the preview", async () => {
    const { sent, apply, handOver } = counted();
    await apply(open("a"));
    const takeBack = handOver("a");
    await apply(preview("a"));
    takeBack();
    await Promise.resolve();
    expect(sent).toEqual([open("a"), preview("a")]);
    await apply(unpreview("a"));
    expect(sent.slice(2)).toEqual([unpreview("a")]);
  });

  it("every other command goes through as it came", async () => {
    const { sent, apply } = counted();
    const reload: BridgeCommand = { type: "reloadSession", key: "a" };
    await apply(reload);
    expect(sent).toEqual([reload]);
  });
});

describe("bringing an opened message into view", () => {
  // A chat 600 points tall over 3,000 of content, 98 of band over its top, 8 clear of each edge.
  const at = (scrollY: number) => ({ scrollY, view: 600, content: 3_000, band: 98, gap: 8 });

  it("leaves a message already in view where it is", () => {
    expect(revealOffset({ y: 300, height: 100 }, at(0))).toBe(0);
  });

  it("scrolls down only as far as shows the message's foot", () => {
    expect(revealOffset({ y: 1_500, height: 100 }, at(0))).toBe(1_500 + 100 + 8 - 600);
  });

  it("scrolls up only as far as shows its top under the band", () => {
    expect(revealOffset({ y: 1_000, height: 100 }, at(1_200))).toBe(1_000 - 98 - 8);
  });

  it("shows one taller than the room from its top", () => {
    expect(revealOffset({ y: 1_000, height: 900 }, at(0))).toBe(1_000 - 98 - 8);
  });

  it("goes no further than the content allows", () => {
    expect(revealOffset({ y: 2_980, height: 40 }, at(0))).toBe(3_000 - 600);
    expect(revealOffset({ y: 20, height: 40 }, at(400))).toBe(0);
  });
});
