// The words of messages for the engine a computer had before, offered for copying by the notice that
// says another one answers there (#5762). The real notice over the browser's storage; the bridge is a
// stand-in. Every name is made up.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
const kept = new Map<string, string>();
const copied: string[] = [];
let copies = true;
let state: ClawtrateState;
let sent: BridgeCommand[];
vi.mock("../src/clipboard.ts", async (original) => ({
  ...(await original<object>()),
  copyText: async (text: string) => {
    if (!copies) return "manual";
    copied.push(text);
    return "copied";
  },
}));
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<object>()),
  useClawtrateState: () => state,
  useBridge: () =>
    ({ send: async (command: BridgeCommand) => void sent.push(command) }) as ClawtrateBridge,
}));

beforeEach(() => {
  sent = [];
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, value),
    removeItem: (name: string) => void kept.delete(name),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  kept.clear();
  copied.length = 0;
  copies = true;
});

const SENDING = "clawtrate.draft-sending.";
/** A message for `engine` that no answer came to, as its box or its thread's kept it. */
const left = (engine: string, more: object = {}, place = `engine:${engine}|t1`) => {
  const all = {
    ...{ id: "send-1", at: 1, text: "Water the roses", handTo: null, emptied: true },
    ...{ chips: [], tasks: [], files: [], quotes: [], ...more },
  };
  kept.set(`${SENDING}${place}|${all.id}`, JSON.stringify(all));
};
/** One that is back in the box `t1` of `engine`, with why. */
const back = (engine: string, words: string) => {
  const lines = [{ id: "why", title: "Couldn't confirm this message.", reason: null }];
  kept.set(`clawtrate.draft.engine:${engine}|t1`, words);
  kept.set(`clawtrate.draft-why.engine:${engine}|t1`, JSON.stringify({ words, lines }));
};
const on = (gatewayId: string, more: Partial<ClawtrateState> = {}): ClawtrateState => ({
  ...initialState,
  connection: { ...initialState.connection, status: "connected", engine: true, gatewayId },
  ...more,
});
const anew = (was: string) =>
  on("new", { newEngine: { id: "engine-1", name: "homelab", was } as const });

/** The notice in the shell of an app that starts now. */
async function shell() {
  const { useOldEngineWords } = await import("../src/OldEngineWords.tsx");
  const announced: string[] = [];
  let says = false;
  const Shell = () => {
    const words = useOldEngineWords((text) => announced.push(text));
    ({ says } = words);
    return createElement("main", null, words.notice);
  };
  let view!: ReturnType<typeof create>;
  const draw = () =>
    act(async () => {
      if (view) view.update(createElement(Shell));
      else view = create(createElement(Shell));
    });
  await draw();
  const under = (id: string) => view.root.findAll((node) => node.props["data-testid"] === id);
  const line = () => under("rail-notice")[0];
  return {
    announced,
    says: () => says,
    /** The words offered, or null with no notice. */
    words: () => {
      const [words] = line()?.findAll((node) => node.props.className === "old-words") ?? [];
      return words === undefined ? null : textOf(words);
    },
    notice: () => (line() === undefined ? null : textOf(line()!)),
    async becomes(next: ClawtrateState) {
      state = next;
      await draw();
    },
    async press(label: string) {
      const button = line()!.findAll(
        (node) =>
          node.type === "button" && (textOf(node) === label || node.props["aria-label"] === label),
      )[0]!;
      await act(async () => (button.props.onClick as () => void)());
    },
    close: () => act(async () => view.unmount()),
  };
}

it("#5762: the notice of a new engine offers a message's words, which stay until they are copied", async () => {
  left("old");
  state = anew("old");
  const app = await shell();
  const said =
    "Clawtrate on homelab isn't the one this computer knew, so its bots and chats may be different.";
  expect(app.notice()).toBe(`${said}This Clawtrate doesn't have this message.Water the rosesCopy`);
  expect(app.announced).toEqual([`${said} This Clawtrate doesn't have this message.`]);
  expect(sent).toEqual([{ type: "dismissNewEngine", id: "engine-1" }]);
  // The host has nothing more to say of it.
  await app.becomes(on("new"));
  expect(app.words()).toBe("Water the roses");
  copies = false;
  await app.press("Copy");
  expect(app.words()).toBe("Water the roses");
  expect(app.announced.at(-1)).toBe("Couldn't copy.");
  copies = true;
  await app.press("Copy");
  expect(copied).toEqual(["Water the roses"]);
  expect(app.notice()).toBeNull();
  expect([...kept.keys()].filter((name) => name.includes("engine:old"))).toEqual([]);
  // Nothing but the notice's own end was ever asked of the host.
  expect(sent).toEqual([{ type: "dismissNewEngine", id: "engine-1" }]);
  await app.close();
});

it("#5762: words not copied yet are offered again after a restart, and not once they were dismissed", async () => {
  left("old");
  state = anew("old");
  const app = await shell();
  await app.close();
  vi.resetModules();
  state = on("new");
  const again = await shell();
  expect(again.words()).toBe("Water the roses");
  await again.press("Dismiss notice");
  expect(again.notice()).toBeNull();
  await again.close();
  vi.resetModules();
  const third = await shell();
  expect(third.notice()).toBeNull();
  expect([...kept.keys()]).toEqual([]);
  await third.close();
});

it("#5762: several messages are offered one after the other, whether back in their box, waiting or from a thread", async () => {
  back("old", "Plant the beans");
  left("old", { id: "send-2", at: 2, said: { title: "Back", reason: null } });
  left("old", { id: "send-3", at: 3, text: "In a thread" }, '["engine:old","ada","t1","m1"]');
  left("other", { id: "send-4", text: "For another computer" });
  kept.set("clawtrate.draft.engine:old|t2", "Never sent");
  state = anew("old");
  const app = await shell();
  const offered: (string | null)[] = [];
  for (let at = 0; at < 3; at += 1) {
    offered.push(app.words());
    await app.press("Copy");
  }
  expect(offered).toEqual(["Plant the beans", "Water the roses", "In a thread"]);
  expect(copied).toEqual(offered);
  expect(app.notice()).toBeNull();
  // Another engine's message and what was only typed stay as they were.
  expect([...kept.keys()].sort()).toEqual([
    "clawtrate.draft-sending.engine:other|t1|send-4",
    "clawtrate.draft.engine:old|t2",
    "clawtrate.old-engine.old",
  ]);
  await app.close();
});

it("#5762: a comment on a quote goes with the words, and a message of files alone offers none", async () => {
  const reply = { at: 1, messageId: "m1", comment: "This one" };
  left("old", { quotes: [{ id: "q1", title: "Ada", text: "the roses", cut: false, reply }] });
  left("old", { id: "send-2", at: 2, text: "" });
  state = anew("old");
  const app = await shell();
  await app.press("Copy");
  expect(copied).toEqual(["This one\n\nWater the roses"]);
  expect(app.notice()).toBeNull();
  await app.close();
});

it("#5762: with no words left for the engine before, the new one is left to the notice as ever", async () => {
  left("other");
  state = anew("old");
  const app = await shell();
  expect([app.notice(), app.says(), sent]).toEqual([null, false, []]);
  await app.close();
});

it("#5762: a message still on its way is waited for, and one its engine took is never offered", async () => {
  const { keepSend } = await import("../src/kept-sends.ts");
  const send = { id: "send-1", at: 1, text: "Water the roses", handTo: null };
  const going = keepSend("engine:old|t1", {
    ...{ ...send, chips: [], tasks: [], files: [], quotes: [] },
  });
  state = anew("old");
  const app = await shell();
  expect([app.notice(), app.says(), sent]).toEqual([null, true, []]);
  await act(async () => going.settled());
  expect([app.notice(), app.says(), sent]).toEqual([null, false, []]);
  await app.close();
});

it("#5762: while the engine before is still one of the app's, its words are left to its chats", async () => {
  left("old");
  state = {
    ...anew("old"),
    botHomes: [{ id: "h2", name: "attic", current: false, connected: false, gatewayId: "old" }],
  } as unknown as ClawtrateState;
  const app = await shell();
  expect([app.notice(), app.says()]).toEqual([null, false]);
  await app.close();
});

it("#5762: a message one window gives back is offered in both, and a copy in one ends it in both", async () => {
  const windows = new Set<(event: { key: string }) => void>();
  vi.stubGlobal("addEventListener", (type: string, heard: never) => {
    if (type === "storage") windows.add(heard);
  });
  vi.stubGlobal("removeEventListener", (_: string, heard: never) => void windows.delete(heard));
  const chat = "engine:old|t1";
  /** Each window is told that why the message is back changed in the browser's storage. */
  const tell = () =>
    act(async () => windows.forEach((heard) => heard({ key: `clawtrate.draft-why.${chat}` })));
  state = anew("old");
  const { keepSend } = await import("../src/kept-sends.ts");
  const { writeDraft } = await import("../src/kept-drafts.ts");
  const { sayWhy } = await import("../src/draft-why.ts");
  const going = keepSend(chat, {
    ...{ id: "send-1", at: 1, text: "Water the roses", handTo: null },
    ...{ chips: [], tasks: [], files: [], quotes: [] },
  });
  const one = await shell();
  vi.resetModules();
  // Its message box looked for why before there was any.
  expect((await import("../src/draft-why.ts")).whyBack(chat)).toEqual([]);
  const two = await shell();
  await act(async () => {
    writeDraft(chat, "Water the roses");
    going.settled();
    sayWhy(chat, { title: "Couldn't confirm this message.", reason: null });
  });
  await tell();
  await one.becomes(on("new"));
  await two.becomes(on("new"));
  expect([one.words(), two.words()]).toEqual(["Water the roses", "Water the roses"]);
  await two.press("Copy");
  await tell();
  expect([one.words(), two.words()]).toEqual([null, null]);
  await one.close();
  await two.close();
});
