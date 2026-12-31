// Removing a computer from this app ends what was typed for its bots and not sent or saved. The
// sheet that asks says in how many chats, and only where the removal takes it along (#6468). Where the
// removal stops the bots there, it says whose run that can interrupt as well (#6469).
// Mounted, on a storage and a host of the test's own. Every name and word is made up.
import type { Bot, BotHome, BridgeCommand, ClawtrateState } from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Machine } from "../src/setup/MachinesSection.tsx";

const storage = new Map<string, string>();
/** Whether the browser's storage has no room for more. */
let full = false;
const heard = new Set<(event: object) => void>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (full) throw new Error("no room");
    storage.set(key, value);
  },
  removeItem: (key: string) => void storage.delete(key),
  key: (at: number) => [...storage.keys()][at] ?? null,
  get length() {
    return storage.size;
  },
});
vi.stubGlobal("addEventListener", (type: string, listener: (event: object) => void) => {
  if (type === "storage") heard.add(listener);
});
vi.stubGlobal("removeEventListener", (_: string, listener: (event: object) => void) => {
  heard.delete(listener);
});
afterAll(() => vi.unstubAllGlobals());

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (each: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

let state: ClawtrateState;
let answer: unknown;
let sent: BridgeCommand[] = [];
vi.mock("../src/bridge.tsx", () => ({
  useBridge: () => ({
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      return answer;
    },
  }),
  useClawtrateState: () => state,
}));
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: (props: { describedBy: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "aria-describedby": props.describedBy }, props.children),
  };
});
const { initialState } = await import("@clawtrate/core");
const { RemoveSheet } = await import("../src/setup/MachinesSection.tsx");
const { keepEntry } = await import("../src/apps/entry-copy.ts");
const { dropDrafts, forgetAppWrites, keepWords, writeDraft } =
  await import("../src/kept-drafts.ts");
const { forgetInstructionsOf } = await import("../src/bots/Instructions.tsx");
const { attachedAs, keepFiles } = await import("../src/kept-files.ts");
const { keepLeft } = await import("../src/kept-sends.ts");
const { forgetSheets, keepSheet, sheetKey } = await import("../src/kept-sheets.ts");
const { addQuote } = await import("../src/quotes.ts");
const { saveForm } = await import("../src/bots/bot-forms.ts");
const { botRestored, taskDeleted } = await import("../src/unsent-here.ts");

const KEEPS = "Clawtrate and your bots keep running on Studio.";
const ENDS = "will be deleted from this Mac. To keep any, go back and copy them first.";
const WARNS = `Unsent words or files in 1 chat ${ENDS}`;
const UNSAVED = `Unsaved changes for its bots ${ENDS}`;
const WORDS = "Bring six blue folders";
const DRAFT = "engine:e1|beds";
const OTHERS = "engine:e10|beds";

const home = (id: string, more: Partial<BotHome> = {}): BotHome => ({
  ...{ id, name: "Studio", kind: "code", current: false, connected: true, gatewayId: "e1" },
  ...{ bots: [], tasksByBot: {} },
  ...more,
});
const studio = { kind: "code", name: "Studio", homeId: "a", current: false } as Machine;

let tree: Renderer | null = null;
let told: string[] = [];
beforeEach(() => {
  [sent, told, answer, full] = [[], [], { state: "removed" }, false];
  state = { ...initialState, botHomes: [home("a"), home("b", { gatewayId: "e10" })] };
});
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  full = false;
  dropDrafts(() => true);
  botRestored("e1", "moss");
  for (const engine of ["e1", "e10"]) {
    forgetInstructionsOf(engine);
    forgetAppWrites(engine);
    forgetSheets(engine);
  }
  storage.clear();
});

const textOf = (each: Instance | string): string =>
  typeof each === "string" ? each : each.children.map(textOf).join("");
const text = () => textOf(tree!.root);
const button = (label: string) =>
  tree!.root.findAll((each) => each.type === "button" && textOf(each) === label)[0]!;
const press = (label: string) => act(async () => (button(label).props.onClick as () => void)());
async function ask(machine: Machine = studio) {
  await act(() => {
    tree = create(
      createElement(RemoveSheet, {
        machine,
        here: "this Mac",
        removal: null,
        onRemoved: () => void told.push("removed"),
        onGone: () => void told.push("gone"),
        onClose: () => void told.push("closed"),
      }),
    );
  });
}
/** What a screen reader says of the sheet as it opens. */
const described = () => {
  const sheet = tree!.root.findAll((each) => each.type === "dialog")[0]!;
  return (sheet.props["aria-describedby"] as string)
    .split(" ")
    .map((id) => textOf(tree!.root.findAll((each) => each.props.id === id)[0]!));
};

it("#6468: removing a computer says its drafts go, and Cancel keeps every word", async () => {
  writeDraft(DRAFT, WORDS);
  await ask();
  expect(described()).toEqual([KEEPS, WARNS]);
  // Never what was typed.
  expect(text()).not.toContain(WORDS);
  expect(button("Cancel").props["data-b-focus"]).toBe(true);
  // The press that deletes says so.
  expect(button("Remove")).toBeUndefined();
  expect(button("Delete and remove").props["data-b-focus"]).toBeUndefined();
  await press("Cancel");
  expect([told, sent]).toEqual([["closed"], []]);
  expect(storage.get(`clawtrate.draft.${DRAFT}`)).toBe(WORDS);
});

it("#6468: once confirmed, the removal still takes along its own drafts and nothing of another computer's", async () => {
  writeDraft(DRAFT, WORDS);
  writeDraft(OTHERS, "Water at dawn");
  await ask();
  await press("Delete and remove");
  expect(sent).toEqual([{ type: "otherComputerForget", homeId: "a" }]);
  expect(told).toEqual(["removed"]);
  expect([...storage]).toEqual([[`clawtrate.draft.${OTHERS}`, "Water at dawn"]]);
});

it("#6468: with nothing typed for that computer the sheet says nothing of drafts", async () => {
  // Another computer's, an emptied box, and what is kept beside words that is nobody's writing.
  writeDraft(OTHERS, WORDS);
  writeDraft(DRAFT, " \n");
  writeDraft("engine:e1|gone:moss", '["beds"]');
  storage.set(`clawtrate.draft-arrived.${DRAFT}`, "1");
  storage.set(`clawtrate.draft-hand-to.${DRAFT}`, "{}");
  storage.set("clawtrate.instructions-draft.e1\nmoss", "{}");
  storage.set("clawtrate.app-writes.e10.gym:w1", '{"id":"w1"}');
  keepSheet(sheetKey("e10", null, "team", "t1"), { name: "Beds" });
  await ask();
  expect(described()).toEqual([KEEPS]);
  expect(button("Remove")).toBeDefined();
  expect(text()).not.toContain("deleted");
});

it("#6468: a computer whose engine is on the list twice keeps its drafts, so the sheet says nothing of them", async () => {
  state = { ...state, botHomes: [home("a"), home("c", { gatewayId: null, engineId: "e1" })] };
  writeDraft(DRAFT, WORDS);
  await ask();
  expect(described()).toEqual([KEEPS]);
  await press("Remove");
  expect(told).toEqual(["removed"]);
  expect(storage.get(`clawtrate.draft.${DRAFT}`)).toBe(WORDS);
});

it("#6468: a computer that lost its connection warns as well, and one never reached doesn't", async () => {
  const away = { connected: false, gatewayId: null };
  writeDraft(DRAFT, WORDS);
  state = { ...state, botHomes: [home("a", { ...away, engineId: "e1" })] };
  await ask();
  expect(described()).toEqual([KEEPS, WARNS]);
  await act(() => tree!.unmount());
  state = { ...state, botHomes: [home("a", away)] };
  await ask();
  expect(described()).toEqual([KEEPS]);
});

it("#6468: a removal that failed took nothing, and says so of the next try too", async () => {
  writeDraft(DRAFT, WORDS);
  answer = { state: "save-failed" };
  await ask();
  await press("Delete and remove");
  expect(described()).toEqual([
    "Couldn't update the list of computers. Studio is still on it.",
    WARNS,
  ]);
  expect(storage.get(`clawtrate.draft.${DRAFT}`)).toBe(WORDS);
  answer = { state: "removed" };
  await press("Try again");
  expect(told).toEqual(["removed"]);
  expect(storage.size).toBe(0);
});

it("#6468: a computer added over SSH and this Mac's background engine warn the same", async () => {
  writeDraft(DRAFT, WORDS);
  state = { ...state, botHomes: [home("a", { kind: "ssh" })] };
  await ask({ ...studio, kind: "ssh", target: "studio" } as Machine);
  expect(described().at(-1)).toBe(WARNS);
  await act(() => tree!.unmount());
  state = { ...state, botHomes: [home("a", { thisMac: true })] };
  await ask({ ...studio, kind: "here" } as Machine);
  expect(described().at(-1)).toBe(WARNS.replace("this Mac", "this app"));
});

const at = { gatewayId: "e1", taskKey: "beds" };
const file = attachedAs({ id: "f1", fileName: "beds.txt", mimeType: "text/plain", sizeBytes: 4 });
const passage = () => addQuote(at, { title: "Beds", where: null, text: WORDS, cut: false });
const send = {
  id: "s1",
  at: 1,
  text: WORDS,
  handTo: null,
  chips: [],
  tasks: [],
  files: [],
  quotes: [],
};
it.each([
  ["held", "gone"],
  ["engine", "sent"],
  ["unread", "gone"],
  ["unread", undefined],
])(
  "#8066: Remove Computer ignores a missing reading file after restart (%s, %s)",
  async (list, missing) => {
    const name = `clawtrate.draft-${list}-files.${DRAFT}`;
    const placeholder = { ...file.info, id: "pdf", reading: { key: "beds", page: 3 }, missing };
    storage.set(name, JSON.stringify([placeholder]));
    await ask();
    expect(described()).toEqual([KEEPS]);
    await act(() => tree!.unmount());
    storage.set(name, JSON.stringify([placeholder, file.info]));
    await ask();
    expect(described()).toEqual([KEEPS, WARNS]);
  },
);

it.each<[string, () => void]>([
  ["a reply in a thread", () => writeDraft('["engine:e1","moss","beds","m1"]', WORDS)],
  ["an answer on a card", () => keepWords(`${DRAFT}|q1|question`, WORDS)],
  ["a message on its way", () => void keepLeft(DRAFT, send)],
  ["a file with no words", () => keepFiles("engine:e1", "beds", [file])],
  [
    "a file another window keeps",
    () => storage.set(`clawtrate.draft-held-files.${DRAFT}`, JSON.stringify([file.info])),
  ],
  [
    "a file that could not be read, kept from before a restart",
    () => storage.set(`clawtrate.draft-unread-files.${DRAFT}`, JSON.stringify([file.info])),
  ],
  [
    "a message box's draft, kept in one entry with what it answers",
    () => storage.set(`clawtrate.draft-entry.${DRAFT}`, `null\n${WORDS}`),
  ],
  [
    "such an answer to a question",
    () => storage.set(`clawtrate.draft-entry.${DRAFT}`, `"q1"\n${WORDS}`),
  ],
  [
    "such a draft beside words an older version kept, once",
    () => {
      storage.set(`clawtrate.draft-entry.${DRAFT}`, `null\n${WORDS}`);
      storage.set(`clawtrate.draft.${DRAFT}`, "Water at dawn");
    },
  ],
  ["a chip", () => storage.set(`clawtrate.draft-chips.${DRAFT}`, "[{}]")],
  ["a linked chat", () => storage.set(`clawtrate.draft-tasks.${DRAFT}`, '["pond"]')],
  ["an older file list", () => storage.set(`clawtrate.draft-files.${DRAFT}`, '["plan.pdf"]')],
  ["a passage", passage],
  ["words the storage has no room for", () => ((full = true), writeDraft(DRAFT, WORDS))],
  ["a passage the storage has no room for", () => ((full = true), passage())],
])("#6468: %s counts as a chat the removal takes from", async (_, type) => {
  type();
  await ask();
  expect(described()).toEqual([KEEPS, WARNS]);
  expect(text()).not.toContain(WORDS);
});

it.each<[string, () => void]>([
  [
    "a routine's form kept from before a restart (#7036)",
    () =>
      storage.set(
        'clawtrate.draft.engine:e1|routine-form|["e1","moss","routine","r1"]',
        '{"v1":""}',
      ),
  ],
  [
    "changes left in a team's sheet (#5912)",
    () => keepSheet(sheetKey("e1", null, "team", "t1"), { name: "Beds" }),
  ],
  ["a page of a bot's Settings", () => writeDraft("engine:e1|knowledge:moss", WORDS)],
  ["a new bot's form", () => saveForm("e1", { id: "f1", name: "Moss" })],
  [
    "a new app's request",
    () => keepWords("engine:e1|new-app", JSON.stringify({ chosen: "moss", asked: WORDS })),
  ],
  [
    "a bot's instructions",
    () => {
      const base = { name: "AGENTS.md", text: "" };
      const drafts = JSON.stringify({ "AGENTS.md": { text: WORDS, base } });
      storage.set("clawtrate.instructions-draft.e1\nmoss", drafts);
    },
  ],
])("#6468: %s is no chat, and is said to go as well", async (_, type) => {
  type();
  await ask();
  expect(described()).toEqual([KEEPS, UNSAVED]);
  await act(() => tree!.unmount());
  writeDraft(DRAFT, WORDS);
  await ask();
  expect(described()).toEqual([
    KEEPS,
    `Unsent words or files in 1 chat and unsaved changes for its bots ${ENDS}`,
  ]);
});

const waits = (id: string) =>
  storage.set(`clawtrate.app-writes.e1.gym:${id}`, JSON.stringify({ id, text: WORDS }));
it("#7835: removing a computer says how many app entries still wait to be saved there, before any is deleted", async () => {
  waits("w1");
  storage.set("clawtrate.app-writes.e10.gym:w9", '{"id":"w9"}');
  await ask();
  expect(described()).toEqual([KEEPS, `1 unsaved app entry ${ENDS}`]);
  expect(text()).not.toContain(WORDS);
  await press("Cancel");
  expect([sent, storage.size]).toEqual([[], 2]);
  await act(() => tree!.unmount());
  storage.set("clawtrate.app-writes.e1.pond:w2", '{"id":"w2"}');
  await ask();
  expect(described()).toEqual([KEEPS, `2 unsaved app entries ${ENDS}`]);
  await press("Delete and remove");
  expect([...storage.keys()]).toEqual(["clawtrate.app-writes.e10.gym:w9"]);
});

it("#7835: app entries are counted beside the chats and the other changes", async () => {
  waits("w1");
  writeDraft(DRAFT, WORDS);
  await ask();
  expect(described()).toEqual([
    KEEPS,
    `Unsent words or files in 1 chat and 1 unsaved app entry ${ENDS}`,
  ]);
  await act(() => tree!.unmount());
  writeDraft("engine:e1|knowledge:moss", WORDS);
  await ask();
  expect(described()).toEqual([
    KEEPS,
    `Unsent words or files in 1 chat, 1 unsaved app entry and unsaved changes for its bots ${ENDS}`,
  ]);
});

it("#7835: an entry the storage had no room for counts once, also one made while the sheet asks", async () => {
  waits("w1");
  await ask();
  expect(described()).toEqual([KEEPS, `1 unsaved app entry ${ENDS}`]);
  // One that changes an entry kept there already, and one that is kept nowhere else.
  await act(() => keepEntry("clawtrate.app-writes.e1.gym:w1", '{"id":"w1","n":2}', "{}"));
  expect(described()).toEqual([KEEPS, `1 unsaved app entry ${ENDS}`]);
  await act(() => keepEntry("clawtrate.app-writes.e1.gym:w2", '{"id":"w2"}', null));
  expect(described()).toEqual([KEEPS, `2 unsaved app entries ${ENDS}`]);
});

it("#6468: each chat counts once, whatever waits in it", async () => {
  writeDraft(DRAFT, WORDS);
  writeDraft('["engine:e1","moss","beds","m1"]', WORDS);
  keepWords(`${DRAFT}|q1|question`, WORDS);
  keepFiles("engine:e1", "beds", [file]);
  passage();
  keepLeft(DRAFT, send);
  writeDraft("engine:e1|paths", WORDS);
  keepFiles("engine:e1", "pond", [{ ...file, key: "f2" }]);
  // Nothing is left of this one to send.
  keepFiles("engine:e1", "shed", [{ ...file, key: "f3", missing: "gone" }]);
  await ask();
  expect(described()).toEqual([KEEPS, `Unsent words or files in 3 chats ${ENDS}`]);
});

it("#6945: a placeholder for a sent file alone does not count as an unsent draft", async () => {
  const recalled = { message: "m1", index: 0 };
  storage.set(
    `clawtrate.draft-unread-files.${DRAFT}`,
    JSON.stringify([{ ...file.info, recalled }]),
  );
  await ask();
  expect(described()).toEqual([KEEPS]);
});

it("#6468: a chat that was deleted isn't counted, as nobody can go back to it", async () => {
  writeDraft(DRAFT, WORDS);
  taskDeleted("e1", "beds", "moss");
  await ask();
  expect(described()).toEqual([KEEPS]);
});

it("#6468: words typed in another window while the sheet asks are warned of before Remove", async () => {
  await ask();
  expect(described()).toEqual([KEEPS]);
  storage.set(`clawtrate.draft.${DRAFT}`, WORDS);
  await act(() => heard.forEach((listener) => listener({ key: `clawtrate.draft.${DRAFT}` })));
  expect(described()).toEqual([KEEPS, WARNS]);
  expect(button("Delete and remove")).toBeDefined();
});

const ssh = { ...studio, kind: "ssh", target: "studio" } as Machine;
const moss = { id: "moss", name: "Moss" } as Bot;
const run = (status: string, more: object = {}) =>
  ({ moss: [{ key: "beds", botId: "moss", status, ...more }] }) as unknown as BotHome["tasksByBot"];
const RUNS = "Moss has a run in progress. Removing Studio can interrupt it.";

it("#6469: where Remove stops the bots' own computer, one sheet says whose run it can interrupt and which drafts go", async () => {
  const at: Partial<BotHome> = { kind: "ssh", tasksRead: true, bots: [moss] };
  writeDraft(DRAFT, WORDS);
  state = { ...state, botHomes: [home("a", { ...at, tasksByBot: run("running") })] };
  await ask(ssh);
  expect(described().slice(1)).toEqual([RUNS, WARNS]);
  expect(button("Cancel").props["data-b-focus"]).toBe(true);
  await press("Cancel");
  expect([told, sent]).toEqual([["closed"], []]);
  expect(storage.get(`clawtrate.draft.${DRAFT}`)).toBe(WORDS);
  // One a question holds is in progress too, and one that ended isn't.
  for (const [tasksByBot, said] of [
    [run("waiting", { asking: { live: true } }), [RUNS]],
    [run("waiting", { asking: {} }), []],
    [run("done"), []],
    [run("queued"), []],
  ] as const) {
    await act(() => tree!.unmount());
    storage.clear();
    dropDrafts(() => true);
    state = { ...state, botHomes: [home("a", { ...at, tasksByBot })] };
    await ask(ssh);
    expect(described().slice(1)).toEqual(said);
  }
});

it("#6469: a computer over SSH that can't be reached, or hasn't listed its tasks, isn't said to be at rest", async () => {
  const UNSURE =
    "Clawtrate can't tell right now if a run is in progress on Studio. Removing that computer can interrupt one.";
  const last: Partial<BotHome> = { kind: "ssh", bots: [moss], tasksByBot: run("done") };
  for (const unread of [last, { ...last, tasksRead: true as const, connected: false }]) {
    state = { ...state, botHomes: [home("a", unread)] };
    await ask(ssh);
    expect(described().slice(1)).toEqual([UNSURE]);
    await act(() => tree!.unmount());
  }
  tree = null;
});

it("#6469: a computer whose bots keep running after Remove is never said to interrupt them", async () => {
  const tasksByBot = run("running");
  state = { ...state, botHomes: [home("a", { tasksRead: true, bots: [moss], tasksByBot })] };
  await ask();
  expect(described()).toEqual([KEEPS]);
});

it("#6468: a draft kept in one entry with what it answers goes with its computer, and one without words isn't counted", async () => {
  storage.set(`clawtrate.draft-entry.${DRAFT}`, "null\n \n");
  await ask();
  expect(described()).toEqual([KEEPS]);
  await act(() => tree!.unmount());
  storage.set(`clawtrate.draft-entry.${DRAFT}`, `null\n${WORDS}`);
  await ask();
  await press("Delete and remove");
  expect(told).toEqual(["removed"]);
  expect(storage.size).toBe(0);
});
