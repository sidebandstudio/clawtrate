// A message taken back to edit, or refused, keeps its files with its words (#4791): the engine holds
// them, and the draft remembers which they are in the browser's storage, so they are there again
// once the window was closed and opened. Read back through a fresh copy of the module, as a window
// opened anew has. Every name is made up.
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type * as KeptFiles from "../src/kept-files.ts";

const storage = new Map<string, string>();
let full = false;
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (full) throw new Error("QuotaExceededError");
    storage.set(key, value);
  },
  removeItem: (key: string) => void storage.delete(key),
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  storage.clear();
  full = false;
});

/** A window opened now: nothing in its memory, the browser's storage as it is. */
async function openWindow(): Promise<typeof KeptFiles> {
  vi.resetModules();
  return await import("../src/kept-files.ts");
}

const SCOPE = "engine:garden";
const TASK = "seedlings";
const info = (id: string, fileName: string) => ({
  id,
  fileName,
  mimeType: "text/plain",
  sizeBytes: 12,
});
const SEEDS = info("e-1", "seeds.txt");
const BEDS = info("e-2", "beds.txt");
const heldByEngine = (window: typeof KeptFiles, ...files: (typeof SEEDS)[]) =>
  files.map((file) => ({ ...window.attachedAs(file), onEngine: true as const }));
const names = (window: typeof KeptFiles, scope = SCOPE, task = TASK) =>
  window.keptFilesOf(scope, task).map((file) => file.name);

it("#4791: files the engine keeps are with their draft again in a window opened later", async () => {
  const first = await openWindow();
  first.keepFiles(SCOPE, TASK, heldByEngine(first, SEEDS, BEDS));

  const later = await openWindow();
  const back = later.keptFilesOf(SCOPE, TASK);
  expect(back.map(({ info, onEngine }) => ({ info, onEngine }))).toEqual([
    { info: SEEDS, onEngine: true },
    { info: BEDS, onEngine: true },
  ]);
  // In that task of that engine alone.
  expect(names(later, SCOPE, "another-task")).toEqual([]);
  expect(names(later, "engine:shed")).toEqual([]);

  // One taken off stays off, and the last one leaves nothing behind.
  later.keepFiles(SCOPE, TASK, back.slice(1));
  expect(names(await openWindow())).toEqual(["beds.txt"]);
  later.keepFiles(SCOPE, TASK, []);
  expect(names(await openWindow())).toEqual([]);
  expect(storage.size).toBe(0);
});

it("#4791: a file only added here stays in its window, and nothing of it is stored", async () => {
  const first = await openWindow();
  first.keepFiles(SCOPE, TASK, [first.attachedAs(SEEDS)]);
  expect(names(first)).toEqual(["seeds.txt"]);
  expect(storage.size).toBe(0);
  expect(names(await openWindow())).toEqual([]);
});

it("#4791: two windows on one draft never lose each other's files", async () => {
  const left = await openWindow();
  const right = await openWindow();
  left.keepFiles(SCOPE, TASK, heldByEngine(left, SEEDS));
  right.keepFiles(SCOPE, TASK, heldByEngine(right, BEDS));
  expect(names(await openWindow())).toEqual(["seeds.txt", "beds.txt"]);

  // Sent from the left one: only its own file leaves the draft.
  left.keepFiles(SCOPE, TASK, []);
  expect(names(await openWindow())).toEqual(["beds.txt"]);
});

it("#4791: storage that can't be read or written leaves the draft as this window has it", async () => {
  const first = await openWindow();
  for (const unreadable of ["{", '"seeds"', '[{"id":7}]', "null"]) {
    storage.set(`clawtrate.draft-engine-files.${SCOPE}|${TASK}`, unreadable);
    expect(names(first)).toEqual([]);
  }
  storage.clear();
  full = true;
  first.keepFiles(SCOPE, TASK, heldByEngine(first, SEEDS));
  expect(names(first)).toEqual(["seeds.txt"]);
});

it("#4791: files moved to another task's draft are stored there and no longer here", async () => {
  const first = await openWindow();
  first.keepFiles(SCOPE, TASK, heldByEngine(first, SEEDS));
  const later = await openWindow();
  later.keepFiles(SCOPE, "listed", later.keptFilesOf(SCOPE, TASK));
  later.keepFiles(SCOPE, TASK, []);
  const last = await openWindow();
  expect(names(last)).toEqual([]);
  expect(names(last, SCOPE, "listed")).toEqual(["seeds.txt"]);
});

it("#4791: a gateway's draft stores none", async () => {
  const first = await openWindow();
  first.keepFiles("ws://127.0.0.1:18789", TASK, heldByEngine(first, SEEDS));
  expect(storage.size).toBe(0);
});
