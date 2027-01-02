import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { DraftPlace } from "@clawtrate/core";
import { observeUpdates } from "../../src/main/chat-updates.ts";
import { draftPlaceFile } from "../../src/main/draft-place.ts";

const place: DraftPlace = {
  bot: "bot",
  task: "task",
  chat: "a".repeat(64),
  revision: "b".repeat(64),
  start: 1,
  end: 5,
  direction: "backward",
  typing: true,
};
let dir: string;
async function folder() {
  dir = await mkdtemp(join(tmpdir(), "draft-place-"));
  return dir;
}
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

it("#8165: two windows can take a saved selection only once, even after another start", async () => {
  const file = draftPlaceFile(await folder());
  await file.save(place);
  const windows = await Promise.all([draftPlaceFile(dir).take(), draftPlaceFile(dir).take()]);
  expect(windows.filter(Boolean)).toEqual([place]);
  expect(await draftPlaceFile(dir).take()).toBeNull();
  expect(await readdir(dir)).toEqual([]);
});

it("#8165: older and broken notes and extra words are silently discarded", async () => {
  const file = draftPlaceFile(await folder());
  const old = JSON.stringify({ version: 0, place });
  const complete = createHash("sha256").update(old).digest("hex") + "\n" + old;
  for (const text of ["{", complete, "x".repeat(50000)]) {
    await writeFile(join(dir, "draft-place"), text);
    expect(await file.take()).toBeNull();
  }
  for (const extra of [
    { start: -1 },
    { end: 0 },
    { direction: "left" },
    { words: "private" },
    { chat: "" },
  ]) {
    expect(await file.save({ ...place, ...extra } as DraftPlace)).toBe(false);
    expect(await file.take()).toBeNull();
  }
  await file.save(place);
  const name = join(dir, "draft-place");
  await writeFile(name, (await readFile(name, "utf8")).replace('"start":1', '"start":2'));
  expect(await file.take()).toBeNull();
});

it("#8165: unwritable notes fail quietly without touching other files", async () => {
  const parent = await folder();
  const blocked = join(parent, "full");
  await writeFile(blocked, "no room");
  const file = draftPlaceFile(blocked);
  expect(await file.save(place)).toBe(false);
  expect(await file.take()).toBeNull();
  expect(await readFile(blocked, "utf8")).toBe("no room");
});

/** The app's side of it, in a build with the switch off. */
async function switchedOff() {
  vi.resetModules();
  vi.doMock("../../src/main/chat-updates.ts", () => ({ CHAT_UPDATES: false, observeUpdates }));
  try {
    return await import("../../src/main/install-draft-return.ts");
  } finally {
    vi.doUnmock("../../src/main/chat-updates.ts");
  }
}

it("#8165: a build with chat updates off makes no call and opens no note", async () => {
  const { installDraftReturn } = await switchedOff();
  const register = vi.fn();
  const root = await folder();
  expect(await installDraftReturn(root, register)).toBe(false);
  expect(register).not.toHaveBeenCalled();
  expect(await readdir(root)).toEqual([]);
});

it("#8165: on, off and on leaves the note and the draft alone while off", async () => {
  const { installDraftReturn } = await switchedOff();
  const root = await folder();
  const original = join(root, "words");
  await writeFile(original, "untouched");
  expect(await draftPlaceFile(root).save(place)).toBe(true);
  const register = vi.fn();
  await installDraftReturn(root, register);
  expect(register).not.toHaveBeenCalled();
  expect(await draftPlaceFile(root).take()).toEqual(place);
  expect(await readFile(original, "utf8")).toBe("untouched");
});

it("#8165: the next start discards interrupted writes and claims without replaying them", async () => {
  const root = await folder();
  const file = draftPlaceFile(root);
  await file.save(place);
  const data = await readFile(join(root, "draft-place"));
  await rm(join(root, "draft-place"));
  for (const name of [
    "draft-place.next",
    "draft-place.claimed",
    "draft-place.08db298f-e2d4-4031-a422-29891d8a98ea",
  ])
    await writeFile(join(root, name), data);
  await writeFile(join(root, "draft-place.other"), "unrelated");
  expect(await draftPlaceFile(root).take()).toBeNull();
  expect(await readdir(root)).toEqual(["draft-place.other"]);
});
