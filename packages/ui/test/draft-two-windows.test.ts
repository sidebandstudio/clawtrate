// One chat open in two windows (#5866): what either has the browser keep stays there, whatever the
// other's box holds. Each window is the modules as one loads them, over the one storage.
import { beforeEach, expect, it, vi } from "vitest";

const HOME = "engine:e1|t1";
const ALONE = `clawtrate.draft.${HOME}`;
const kept = new Map<string, string>();
/** Characters a value may have; a write past that is refused, and leaves what was there. */
let room = Infinity;
beforeEach(() => {
  kept.clear();
  room = Infinity;
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem(name: string, value: string) {
      if (value.length > room) throw new Error("QuotaExceededError");
      kept.set(name, value);
    },
    removeItem: (name: string) => void kept.delete(name),
  });
});

/** A window with the chat's box drawn, as the composer draws it. */
async function openWindow() {
  vi.resetModules();
  const drafts = await import("../src/kept-drafts.ts");
  const answers = await import("../src/draft-answers.ts");
  const secret = await import("../src/secret-draft.ts");
  const composer = await import("../src/Composer.tsx");
  const hand = await import("../src/hand-to.ts");
  const drawn = drafts.readDraft(HOME);
  const draw = (words: string) =>
    words === "" ? answers.boxEmptied(HOME, null) : answers.boxBegun(HOME, words);
  draw(drawn);
  const set = (words: string, how = {}) => {
    secret.writeWords(HOME, words, { answers: null, ...how });
    draw(drafts.readDraft(HOME));
  };
  return {
    ...{ ...drafts, ...answers, ...secret, ...composer, ...hand, drawn, set },
    /** Letter by letter, from what the box holds. */
    type(words: string) {
      const before = drafts.typedHere(HOME) ? drafts.readDraft(HOME) : drawn;
      for (const letter of words)
        set(`${drafts.typedHere(HOME) ? drafts.readDraft(HOME) : before}${letter}`);
    },
  };
}
/** What the box of a window opened now shows, and the question it answers. */
async function opened() {
  const window = await openWindow();
  return [window.drawn, window.draftAnswers(HOME)];
}

const bo = { botId: "b", name: "Bo", insert: "@Bo" };

it("#8351: clearing an older copy leaves the line another window added and the one it started with", async () => {
  const a = await openWindow();
  a.set("Do not send.");
  const b = await openWindow();
  b.type("\nDraft a reply.");
  a.set("");
  expect(await opened()).toEqual(["Do not send.\nDraft a reply.", null]);
});

it("#8351: clearing an older copy leaves a message another window added a line above", async () => {
  const a = await openWindow();
  a.set("Do not send.");
  const b = await openWindow();
  b.set(`Draft a reply.\n${b.drawn}`);
  a.set("");
  expect(await opened()).toEqual(["Draft a reply.\nDo not send.", null]);
});

it("#8351: each window clears its own draft even when the other now includes the same line", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  a.set("Draft a reply.");
  b.set("Do not send.");
  a.set("Do not send.\nDraft a reply.");
  b.set("");
  expect(await opened()).toEqual(["Do not send.\nDraft a reply.", null]);
  a.set("");
  expect(await opened()).toEqual(["", null]);
});

it("#8351: sending the older copy leaves the longer message whole", async () => {
  const a = await openWindow();
  a.set("Do not send.");
  const b = await openWindow();
  b.type("\nDraft a reply.");
  a.set("", { sent: "Do not send.", at: { from: 0, to: 0 } });
  expect(await opened()).toEqual(["Do not send.\nDraft a reply.", null]);
});

it("#8351: replacing an older copy with storage full keeps the whole message through a retry", async () => {
  const a = await openWindow();
  a.set("Do not send.");
  const b = await openWindow();
  b.type("\nDraft a reply.");
  room = 0;
  a.set("Ask first.");
  expect(a.unkeptDrafts().get(HOME)).toBe(Infinity);
  expect(await opened()).toEqual(["Do not send.\nDraft a reply.", null]);
  room = Infinity;
  a.storeAgain(HOME, { gatewayId: "e1", taskKey: "t1" });
  expect(await opened()).toEqual(["Do not send.\nDraft a reply.\nAsk first.", null]);
  a.set("");
  expect(await opened()).toEqual(["Do not send.\nDraft a reply.", null]);
});

it("#8350: the same first letter keeps the choice here and asks on reopening", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  a.writeDraftHandTo(HOME, bo);
  a.type("W");
  b.type("Water");
  expect(b.readDraftHandTo(HOME)).toBeNull();
  b.set("");
  const fresh = await openWindow();
  expect([fresh.drawn, fresh.needsRecipient(HOME)]).toEqual(["W", true]);
  expect(a.readDraftHandTo(HOME)).toEqual(bo);
  a.type("ater");
  expect((await openWindow()).readDraftHandTo(HOME)).toEqual(bo);
});

it("#8350: an old copy with the same words cannot put another window's message under Bo", async () => {
  const a = await openWindow();
  a.set("Yes");
  const b = await openWindow();
  b.set("");
  const c = await openWindow();
  b.writeDraftHandTo(HOME, bo);
  b.set("Yes");
  c.set("Next");
  expect((await openWindow()).needsRecipient(HOME)).toBe(true);
  a.set("");
  const fresh = await openWindow();
  expect(fresh.readDraftHandTo(HOME)).toBeNull();
  expect(fresh.drawn).toContain("Next");
});

it("#8352: clearing an older draft leaves the app off after it was removed on reopening", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  a.set("Water");
  a.writeDraftApp(HOME, "garden");
  b.writeDraftApp(HOME, "garden");
  b.set("Pick");
  const reopened = await openWindow();
  expect(reopened.readDraftApp(HOME)).toBe("garden");
  reopened.writeDraftApp(HOME, "");
  expect((await openWindow()).readDraftApp(HOME)).toBe("");
  a.set("");
  expect((await openWindow()).readDraftApp(HOME)).toBe("");
});

it("#8350: a stand-in moves the words and bot another window put in place of those shown", async () => {
  const first = await openWindow();
  first.set("Old");
  first.boxLeft(HOME);
  const [a, b] = [await openWindow(), await openWindow()];
  expect(a.drawn).toBe("Old");
  b.set("New");
  b.writeDraftHandTo(HOME, bo);
  b.boxLeft(HOME);
  expect(a.followDraft("engine:e1", "e1", "t1", "t2")).toBe(false);
  const moved = "engine:e1|t2";
  expect([a.readDraft(moved), a.readDraftHandTo(moved)]).toEqual(["New", bo]);
});

it("#8350: a stand-in's words cleared in another window don't come back in its conversation", async () => {
  const first = await openWindow();
  first.set("Old");
  first.boxLeft(HOME);
  const [a, b] = [await openWindow(), await openWindow()];
  b.set("");
  b.boxLeft(HOME);
  // The box still shows the old words, so it has to be drawn anew.
  expect(a.followDraft("engine:e1", "e1", "t1", "t2")).toBe(false);
  expect(a.readDraft("engine:e1|t2")).toBe("");
});

it("#8350: an empty stand-in moves the words and bot left by a closed window", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  b.writeDraftHandTo(HOME, bo);
  b.set("For Bo");
  b.boxLeft(HOME);
  const carried = a.followDraft("engine:e1", "e1", "t1", "t2");
  const main = "engine:e1|t2";
  expect([a.keptDraft(main), a.readDraftHandTo(main)]).toEqual(["For Bo", bo]);
  expect(carried).toBe(false);
});

it("#8352: removing the app survives the second writer leaving", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  a.set("Water");
  a.writeDraftApp(HOME, "garden");
  b.set("Pick");
  b.writeDraftApp(HOME, "");
  a.writeDraftApp(HOME, "");
  b.set("");
  b.writeDraftApp(HOME, null);
  const fresh = await openWindow();
  expect([fresh.drawn, fresh.readDraftApp(HOME)]).toEqual(["Water", ""]);
});

it("#8350: a refused recipient leaves the words stored and waiting for a choice", async () => {
  const a = await openWindow();
  room = 20;
  a.writeDraftHandTo(HOME, bo);
  a.set("Hello");
  expect(a.keptDraft(HOME)).toBe("Hello");
  expect(a.readDraftHandTo(HOME)).toEqual(bo);
  expect((await openWindow()).needsRecipient(HOME)).toBe(true);
});

it("#8350: removing Bo and deleting the mention survives the other window sending", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  a.writeDraftHandTo(HOME, bo);
  a.set("Water");
  b.set("Pick");
  a.set("@Bo Water");
  a.writeDraftHandTo(HOME, null);
  a.set("Water");
  expect(a.readDraftHandTo(HOME)).toBeNull();
  b.set("", { sent: "Pick", at: { from: 0, to: 0 } });
  b.writeDraftApp(HOME, null);
  b.writeDraftHandTo(HOME, null);
  const fresh = await openWindow();
  expect([fresh.drawn, fresh.readDraftHandTo(HOME)]).toEqual(["Water", null]);
});

it("#5866: a letter typed and taken out in one window leaves the words another one stored", async () => {
  const [here, there] = [await openWindow(), await openWindow()];
  here.set("Water the beans", { meant: "q1" });
  // Written empty once more, or a secret typed in it, an empty box changes nothing there.
  there.set("");
  there.set("made-up-gate-key", { answers: "q2" });
  there.set("");
  expect(await opened()).toEqual(["Water the beans", "q1"]);
  there.type("a");
  there.set("");
  // What stood beside another window's words is a message.
  expect(await opened()).toEqual(["Water the beans", null]);
});

it("#5866: words typed in two windows by turns are both kept, each once", async () => {
  const [here, there] = [await openWindow(), await openWindow()];
  here.type("Water");
  there.type("Pick");
  here.type(" the beds");
  there.type(" the beans");
  here.type(" today");
  expect(await opened()).toEqual(["Water the beds today\nPick the beans", null]);
});

it("#5866: a message sent or cleared in one window takes its own words alone", async () => {
  for (const how of [{}, { sent: "Pick the beans", at: { from: 0, to: 0 } }]) {
    kept.clear();
    const [here, there] = [await openWindow(), await openWindow()];
    here.type("Water the beds");
    there.type("Pick the beans");
    there.set("", how);
    expect(await opened()).toEqual(["Water the beds", null]);
    here.set("");
    expect(kept.size).toBe(0);
  }
});

it("#5866: words a window was opened with can be changed and cleared there, those typed elsewhere since can't", async () => {
  const here = await openWindow();
  here.type("Water the beds");
  const there = await openWindow();
  there.type(" today");
  expect(await opened()).toEqual(["Water the beds today", null]);
  there.set("");
  expect(await opened()).toEqual(["", null]);
  here.type(" at noon");
  const late = await openWindow();
  here.type(" and at six");
  late.set("");
  expect(await opened()).toEqual(["Water the beds at noon and at six", null]);
});

it("#5866: what either window's words are for is never said of the other's", async () => {
  const [here, there] = [await openWindow(), await openWindow()];
  here.set("The north one", { meant: "q1" });
  there.set("Pick the beans", { meant: null });
  expect(await opened()).toEqual(["The north one\nPick the beans", null]);
  there.setDraftAnswers(HOME, "q1");
  here.setDraftAnswers(HOME, "q1");
  expect(await opened()).toEqual(["The north one\nPick the beans", null]);
});

it("#5866: the same words in both windows stay when one of them is cleared", async () => {
  const [here, there] = [await openWindow(), await openWindow()];
  here.type("Water");
  there.type("Water");
  expect(await opened()).toEqual(["Water", null]);
  there.set("");
  expect(await opened()).toEqual(["Water", null]);
});

it("#5866: words an older version kept stay under their name while another window's box is empty", async () => {
  const there = await openWindow();
  kept.set(ALONE, "Water the beds");
  there.set("");
  expect([...kept]).toEqual([[ALONE, "Water the beds"]]);
  there.type("a");
  there.set("");
  expect(await opened()).toEqual(["Water the beds", null]);
});

it("#5866: with no room for both, what another window stored stays, and the words are said not to be kept", async () => {
  const [here, there] = [await openWindow(), await openWindow()];
  here.type("Water the beds");
  room = 25;
  there.set("Pick the beans");
  expect(await opened()).toEqual(["Water the beds", null]);
  expect(there.unkeptDrafts().get(HOME)).toBe(Infinity);
  room = Infinity;
  there.storeAgain(HOME, { gatewayId: "e1", taskKey: "t1" });
  expect(await opened()).toEqual(["Water the beds\nPick the beans", null]);
  // Refused for a while, a window's own older words are none of another's.
  room = 40;
  there.type(" and the peas today");
  room = Infinity;
  there.type(".");
  expect(await opened()).toEqual(["Water the beds\nPick the beans and the peas today.", null]);
});

it("#5866: a message taken back goes in once with what another window keeps there", async () => {
  const [here, there] = [await openWindow(), await openWindow()];
  here.type("Water the beds");
  const back = { text: "Pick the beans", attachments: [] };
  there.keepTakenBack("engine:e1", { gatewayId: "e1", taskKey: "t1" }, { id: "m1" }, back);
  expect(await opened()).toEqual(["Pick the beans\n\nWater the beds", null]);
});

it("#5866: a message taken back with its chat closed and no room for it takes nothing that came there since", async () => {
  const [here, there] = [await openWindow(), await openWindow()];
  there.drawnNoMore(HOME);
  here.type("Water the beds");
  room = 30;
  const back = { text: "Pick the beans", attachments: [] };
  there.keepTakenBack("engine:e1", { gatewayId: "e1", taskKey: "t1" }, { id: "m1" }, back);
  expect(there.unkeptDrafts().get(HOME)).toBe(Infinity);
  here.type(" today");
  there.set("");
  expect(await opened()).toEqual(["Water the beds today", null]);
});
