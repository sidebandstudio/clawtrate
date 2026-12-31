// The app that was copied to another Mac with its engine (#7319) finds what was typed under the id its
// engine has there, and nothing of it goes out by itself. The storage is a stand-in.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { COPIED_ENTRY, followCopied, moveCopiedWords } from "../src/copied-words.ts";
import { localHomeOf } from "../src/local-home.ts";

const FROM = "0d9c1f7e-1111-4f1e-9a55-aaaaaaaaaaaa";
const TO = "7b2e4c10-2222-4a7d-8c11-bbbbbbbbbbbb";
const storage = new Map<string, string>();
/** How many changes of the storage are made before the page ends, or its storage is full. */
let left = Infinity;
const change = (work: () => void) => {
  if (left <= 0) throw new Error("QuotaExceededError");
  left -= 1;
  work();
};
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => change(() => storage.set(key, value)),
  removeItem: (key: string) => change(() => storage.delete(key)),
  key: (at: number) => [...storage.keys()][at] ?? null,
  get length() {
    return storage.size;
  },
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  storage.clear();
  left = Infinity;
});

const MOVED = "clawtrate.copied-words";
const FORM = { id: "b1", name: "Heron", job: "Watches the pond.", request: "Start now." };
/** What a page keeps for the engine `on`, with what waits to go as `waits` says. */
const kept = (on: string, waits: boolean): [string, string][] => [
  [`clawtrate.draft-entry.engine:${on}|t1`, "null\nWater the beds"],
  [`clawtrate.draft-files.engine:${on}|t1`, '["plan.pdf"]'],
  [`clawtrate.draft.["engine:${on}","moss","t1","m1"]`, `See clawtrate://file/${FROM}/t1/f1`],
  [`clawtrate.instructions-draft.${on}\nmoss`, "{}"],
  // The host's own id for this computer's bots, which it makes from their engine's.
  [`clawtrate.list.${localHomeOf(on)}`, JSON.stringify([localHomeOf(on), "another"])],
  [
    `clawtrate.draft.kept/engine:${on}|new-bot|b1`,
    `1 ${JSON.stringify({ ...FORM, ...(waits && { create: { id: "c1", provider: "codex", request: "" } }), at: 5 })}`,
  ],
  [
    `clawtrate.app-writes.${on}.gym:w1`,
    JSON.stringify({ id: "w1", order: 1, refused: waits ? null : COPIED_ENTRY }),
  ],
  [
    `clawtrate.app-writes.${on}.gym:w2`,
    JSON.stringify({ id: "w2", order: 2, refused: "An entry changed." }),
  ],
];
const others: [string, string][] = [
  ["clawtrate.theme", "dark"],
  ["clawtrate.draft-entry.engine:another|t1", "null\nOf another computer"],
];
const all = () => new Map([...storage].filter(([name]) => name !== MOVED));

it("#7319: all that was typed is there under the copy's id, and what waited to go waits for a press", () => {
  for (const [name, value] of [...kept(FROM, true), ...others]) storage.set(name, value);
  moveCopiedWords(FROM, TO);
  expect(all()).toEqual(new Map([...others, ...kept(TO, false)]));
});

it("#8497: copying a Mac keeps links as typed in both local and other computers' drafts", () => {
  const words = `See clawtrate://chat?bot=moss&gateway=${FROM}&text=Hello  \n${localHomeOf(FROM)}`;
  const box = (engine: string) => `clawtrate.draft-entry.engine:${engine}|t1`;
  const app = "clawtrate.app-writes.another.gym:w1";
  const waiting = JSON.stringify({
    id: "w1",
    change: { values: [["note", words]] },
    refused: null,
  });
  const routine = (on: string) =>
    `clawtrate.draft.engine:${on}|routine-form|["${on}","moss","new-routine"]`;
  const form = JSON.stringify({ draft: { text: words } });
  storage.set(routine(FROM), form);
  storage.set(box("another"), "null\n" + words);
  storage.set(box(FROM), "null\n" + words);
  storage.set(app, waiting);
  storage.set("clawtrate.firstHome", localHomeOf(FROM));
  storage.set("clawtrate.app", FROM + "\ngym");
  moveCopiedWords(FROM, TO);
  expect(storage.get(routine(TO))).toBe(form);
  expect(storage.get(box("another"))).toBe("null\n" + words);
  expect(storage.get(box(TO))).toBe("null\n" + words);
  expect(storage.has(box(FROM))).toBe(false);
  expect(storage.get(app)).toBe(waiting);
  expect(storage.get("clawtrate.firstHome")).toBe(localHomeOf(TO));
  expect(storage.get("clawtrate.app")).toBe(TO + "\ngym");
});

it("#8497: a copied page note and starter choices follow their engine without editing the note", () => {
  const prefix = (on: string) => `clawtrate.draft.kept/engine:${on}|`;
  const note = (on: string) =>
    `1 ${JSON.stringify([[{ home: `engine:${on}|t1`, text: FROM }], [], []])}`;
  const plan = (engine: string) => `1 ${JSON.stringify({ reviewed: { engine }, starters: [] })}`;
  storage.set(prefix(FROM) + "t1|page-edits", note(FROM));
  storage.set(prefix(FROM) + "starter-bots|b1", plan(FROM));
  moveCopiedWords(FROM, TO);
  expect(storage.get(prefix(TO) + "t1|page-edits")).toBe(note(TO));
  expect(storage.get(prefix(TO) + "starter-bots|b1")).toBe(plan(TO));
});

it("#7319: a page that ends anywhere in the middle loses nothing, and the next start goes on", () => {
  for (let stop = 0; stop < 20; stop += 1) {
    storage.clear();
    left = Infinity;
    for (const [name, value] of [...kept(FROM, true), ...others]) storage.set(name, value);
    left = stop;
    moveCopiedWords(FROM, TO);
    // Each entry is whole in one of its two places at least.
    const [before, after] = [kept(FROM, true), kept(TO, false)];
    for (const [at, [name, value]] of before.entries())
      expect(
        [storage.get(name) === value, storage.get(after[at]![0]) === after[at]![1]],
        `${stop}: ${name}`,
      ).toContain(true);
    left = Infinity;
    moveCopiedWords(FROM, TO);
    expect(all(), String(stop)).toEqual(new Map([...others, ...after]));
  }
});

it("#7319: what was typed in the copy since stays, and the first Mac's words in the list are its own", () => {
  const box = (on: string) => `clawtrate.draft-entry.engine:${on}|t1`;
  storage.set(box(FROM), "null\nFrom before");
  storage.set(box(TO), "null\nTyped here");
  moveCopiedWords(FROM, TO);
  expect([storage.get(box(TO)), storage.get(box(FROM))]).toEqual([
    "null\nTyped here",
    "null\nFrom before",
  ]);
  // The first Mac was added as another computer: what is typed for its bots is never moved.
  storage.clear();
  moveCopiedWords(FROM, TO);
  storage.set(box(FROM), "null\nFor the first Mac");
  moveCopiedWords(FROM, TO);
  expect(storage.get(box(FROM))).toBe("null\nFor the first Mac");
});

it("#7319: the page moves them once its own engine says it is a copy, before anything else hears it", () => {
  const box = (on: string) => `clawtrate.draft-entry.engine:${on}|t1`;
  storage.set(box(FROM), "null\nWater the beds");
  let state: ClawtrateState = initialState;
  const listeners: ((state: ClawtrateState) => void)[] = [];
  const bridge = {
    getState: () => state,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.push(listener);
      return () => {};
    },
    send: async (_command: BridgeCommand) => {},
  } as unknown as ClawtrateBridge;
  followCopied(bridge);
  const read: (string | undefined)[] = [];
  bridge.subscribe(() => void read.push(storage.get(box(TO))));
  const says = (engineCopied?: ClawtrateState["engineCopied"]) => {
    state = {
      ...initialState,
      connection: { ...initialState.connection, status: "connected", gatewayId: TO },
      ...(engineCopied && { engineCopied }),
    };
    for (const listener of listeners) listener(state);
  };
  says();
  // Another computer's engine that was copied: this app wasn't, and says nothing of where from.
  says({ state: "asking" });
  expect(read).toEqual([undefined, undefined]);
  says({ state: "asking", from: FROM });
  expect(read.at(-1)).toBe("null\nWater the beds");
});
